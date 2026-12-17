package com.example.backend.service;

import com.example.backend.dto.OrderDto;
import com.example.backend.entity.ClientUser;
import com.example.backend.entity.Order;
import com.example.backend.entity.Order.DeliveryMethod;
import com.example.backend.entity.Order.OrderStatus;
import com.example.backend.entity.Order.RequestType;
import com.example.backend.entity.OrderFile;
import com.example.backend.repository.ClientUserRepository;
import com.example.backend.repository.OrderFileRepository;
import com.example.backend.repository.OrderRepository;
import com.example.backend.util.HangulSimilarity;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

@Slf4j
@Service
@RequiredArgsConstructor
public class ClientService {

    private final ClientUserRepository clientUserRepository;
    private final OrderRepository orderRepository;
    private final OrderFileRepository orderFileRepository;
    private final S3Client s3Client;
    private final MailService mailService;

    @Value("${r2.bucket}")
    private String bucket;

    @Value("${r2.public-url}")
    private String publicUrl;

    /** 관리자 대리 발주 — 거래처 ID 로 직접 발주 생성. 메일발주 받은 건을 관리자가 일괄 처리할 때 사용. */
    @Transactional
    public OrderDto.Response submitOrderByClientId(
            Long clientId,
            String title,
            String additionalItems,
            String note,
            String dueDate,
            String dueTime,
            String deliveryMethod,
            String deliveryAddress,
            List<MultipartFile> files
    ) {
        ClientUser client = clientUserRepository.findById(clientId)
                .orElseThrow(() -> new RuntimeException("거래처를 찾을 수 없습니다."));
        return submitOrderForClient(client, title, additionalItems, note,
                dueDate, dueTime, deliveryMethod, deliveryAddress, files);
    }

    /** 수동 작성 지시서용 빈 주문 생성 — FlexSign 에서 이미 그려놓은 지시서에 QR + 주문번호만
     *  덧붙여 PDF24 로 등록할 때 쓴다. 거래처는 필수, 제목/납기/배송은 워처 [신규 작성] 폼에서
     *  같이 받아 채워둔다(빈/null 은 그대로 미입력 유지). mail/저장은 생략 — 일반 발주가 아니라
     *  QR 부여 전용. 관리자가 직접 등록하는 흐름이라 접수 단계를 건너뛰고 바로 IN_PROGRESS 로 진입한다. */
    @Transactional
    public OrderDto.Response createQrOnlyOrder(
            Long clientId,
            String title,
            String dueDate,
            String deliveryMethod,
            String deliveryAddress
    ) {
        ClientUser client = clientUserRepository.findById(clientId)
                .orElseThrow(() -> new RuntimeException("거래처를 찾을 수 없습니다."));
        String orderNumber = generateOrderNumber(RequestType.ORDER);
        LocalDate parsedDueDate = (dueDate == null || dueDate.isBlank())
                ? null : LocalDate.parse(dueDate);
        DeliveryMethod parsedDelivery = (deliveryMethod == null || deliveryMethod.isBlank())
                ? null : DeliveryMethod.valueOf(deliveryMethod);
        String trimmedTitle = (title == null || title.isBlank()) ? null : title.trim();
        String trimmedAddress = (deliveryAddress == null || deliveryAddress.isBlank())
                ? null : deliveryAddress.trim();
        Order order = Order.builder()
                .orderNumber(orderNumber)
                .requestType(RequestType.ORDER)
                .client(client)
                .title(trimmedTitle)
                .hasSMPS(false)
                .additionalItems(null)
                .note(null)
                .dueDate(parsedDueDate)
                .dueTime(null)
                .deliveryMethod(parsedDelivery)
                .deliveryAddress(trimmedAddress)
                .status(OrderStatus.IN_PROGRESS)
                .build();
        return OrderDto.toResponse(orderRepository.save(order));
    }

    private OrderDto.Response submitOrderForClient(
            ClientUser client,
            String title,
            String additionalItems,
            String note,
            String dueDate,
            String dueTime,
            String deliveryMethod,
            String deliveryAddress,
            List<MultipartFile> files
    ) {
        String orderNumber = generateOrderNumber(RequestType.ORDER);

        // 대리 발주 흐름에서는 납기/배송을 비워둘 수 있음 — 인쇄 매칭 다이얼로그에서 확정.
        // 빈 문자열/null 둘 다 미입력으로 취급한다.
        LocalDate parsedDueDate = (dueDate == null || dueDate.isBlank())
                ? null : LocalDate.parse(dueDate);
        DeliveryMethod parsedDelivery = (deliveryMethod == null || deliveryMethod.isBlank())
                ? null : DeliveryMethod.valueOf(deliveryMethod);

        Order order = Order.builder()
                .orderNumber(orderNumber)
                .requestType(RequestType.ORDER)
                .client(client)
                .title(title)
                .hasSMPS(additionalItems != null && additionalItems.contains("SMPS"))
                .additionalItems(additionalItems)
                .note(note)
                .dueDate(parsedDueDate)
                .dueTime(dueTime)
                .deliveryMethod(parsedDelivery)
                .deliveryAddress(deliveryAddress)
                .status(OrderStatus.RECEIVED)
                .build();

        return saveRequest(order, client, files);
    }

    private OrderDto.Response saveRequest(Order order, ClientUser client, List<MultipartFile> files) {
        Order saved = orderRepository.save(order);
        List<MultipartFile> uploadedFiles = uploadFiles(saved, files);

        try {
            mailService.sendOrderNotification(buildOrderNotification(saved, client), uploadedFiles);
        } catch (Exception e) {
            log.error("메일 발송 호출 실패: {}", e.getMessage());
        }

        return OrderDto.toResponse(saved);
    }

    private List<MultipartFile> uploadFiles(Order saved, List<MultipartFile> files) {
        List<MultipartFile> uploadedFiles = new ArrayList<>();
        if (files == null) {
            return uploadedFiles;
        }

        for (MultipartFile file : files) {
            if (file == null || file.isEmpty()) {
                continue;
            }

            try {
                String originalName = file.getOriginalFilename() != null ? file.getOriginalFilename() : "unknown";
                String extension = originalName.contains(".")
                        ? originalName.substring(originalName.lastIndexOf("."))
                        : "";
                String key = "orders/" + saved.getOrderNumber() + "/" + UUID.randomUUID() + extension;

                try (java.io.InputStream in = file.getInputStream()) {
                    s3Client.putObject(
                            PutObjectRequest.builder()
                                    .bucket(bucket)
                                    .key(key)
                                    .contentType(file.getContentType())
                                    .build(),
                            RequestBody.fromInputStream(in, file.getSize())
                    );
                }

                String normalizedPublicUrl = publicUrl.endsWith("/") ? publicUrl : publicUrl + "/";
                String fileUrl = normalizedPublicUrl + key;

                OrderFile orderFile = OrderFile.builder()
                        .order(saved)
                        .originalName(originalName)
                        .storedName(key)
                        .fileUrl(fileUrl)
                        .fileSize(file.getSize())
                        .contentType(file.getContentType())
                        .build();

                orderFileRepository.save(orderFile);
                saved.getFiles().add(orderFile);
                uploadedFiles.add(file);
            } catch (Exception e) {
                log.warn("R2 파일 업로드 실패 [{}]: {}", file.getOriginalFilename(), e.getMessage());
                uploadedFiles.add(file);
            }
        }

        return uploadedFiles;
    }

    private String generateOrderNumber(RequestType requestType) {
        String date = LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyMMdd"));
        String prefix = (requestType == RequestType.QUOTE ? "견적-" : "주문-") + date + "-";
        // count(prefix) + 1 은 중간에 삭제된 row 가 있으면 이미 사용 중인 번호를 다시 만들어
        // unique 제약 위반(2026-05-06 운영 중 발생). MAX(suffix) + 1 로 채번해 빈 슬롯을 건너뛴다.
        // 비표준 번호(예: 수기로 넣은 "주문-260506-EXTRA")는 0 으로 무시 — 정상 NN 만 카운트.
        int maxSuffix = orderRepository.findByOrderNumberStartingWith(prefix).stream()
                .map(Order::getOrderNumber)
                .map(num -> num.substring(prefix.length()))
                .mapToInt(s -> {
                    try {
                        return Integer.parseInt(s);
                    } catch (NumberFormatException e) {
                        return 0;
                    }
                })
                .max()
                .orElse(0);
        return String.format("%s%02d", prefix, maxSuffix + 1);
    }

    private MailService.OrderNotification buildOrderNotification(Order order, ClientUser client) {
        List<MailService.StoredFileLink> storedFiles = order.getFiles().stream()
                .map(file -> new MailService.StoredFileLink(file.getOriginalName(), file.getFileUrl()))
                .toList();

        return new MailService.OrderNotification(
                order.getOrderNumber(),
                order.getRequestType().name(),
                requestTypeLabel(order.getRequestType()),
                order.getCreatedAt(),
                client.getCompanyName(),
                client.getContactName(),
                client.getPhone(),
                order.getTitle(),
                order.getAdditionalItems(),
                order.getNote(),
                order.getDueDate(),
                order.getDueTime(),
                deliveryMethodLabel(order.getDeliveryMethod()),
                order.getDeliveryAddress(),
                storedFiles
        );
    }

    private String requestTypeLabel(RequestType requestType) {
        return requestType == RequestType.QUOTE ? "견적 요청" : "작업 요청";
    }

    private String deliveryMethodLabel(DeliveryMethod deliveryMethod) {
        if (deliveryMethod == null) {
            return null;
        }
        return switch (deliveryMethod) {
            case CARGO -> "화물 발송";
            case QUICK -> "퀵 발송";
            case DIRECT -> "직접 배송";
            case PICKUP -> "직접 수령";
            case LOCAL_CARGO -> "지방화물차 배송";
            case TBD -> "배송 추후결정";
        };
    }
}
