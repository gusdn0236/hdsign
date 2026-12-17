package com.example.backend.security;

import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.io.InputStream;
import java.util.Locale;
import java.util.Map;

/**
 * 사진 업로드 검사(2026-12-17 보안 점검).
 *
 * 예전엔 파일 이름의 확장자와 브라우저가 보낸 Content-Type 을 그대로 R2 에 저장해서,
 * 로그인 없이 열린 증거사진 업로드로 .html/.svg 같은 "스크립트가 도는 파일"을 올리고
 * 공개 R2 주소로 열게 만들 수 있었다.
 *
 * 이제는
 *  1) 확장자 화이트리스트(사진만),
 *  2) 파일 앞부분 바이트(매직 바이트)가 실제 그 사진 형식인지,
 *  3) 저장할 Content-Type 은 서버가 확장자로 정함(브라우저 값 무시)
 * 을 확인한다. SVG 는 스크립트를 담을 수 있어 받지 않는다.
 */
public final class ImageUploadValidator {

    private ImageUploadValidator() {}

    /** 허용 확장자 → 저장할 Content-Type. */
    private static final Map<String, String> TYPES = Map.of(
            ".jpg", "image/jpeg",
            ".jpeg", "image/jpeg",
            ".png", "image/png",
            ".gif", "image/gif",
            ".webp", "image/webp",
            ".bmp", "image/bmp",
            ".heic", "image/heic",
            ".heif", "image/heif"
    );

    /** 검사를 통과한 사진의 확장자(소문자, 점 포함)와 저장용 Content-Type. */
    public record Checked(String extension, String contentType) {}

    /**
     * 사진이 아니면 IllegalArgumentException.
     * 확장자가 없으면 매직 바이트로 형식을 정한다(카메라 앱이 이름 없이 보내는 경우 대비).
     */
    public static Checked check(MultipartFile file) {
        if (file == null || file.isEmpty()) throw new IllegalArgumentException("빈 파일입니다.");
        byte[] head = readHead(file);
        String sniffed = sniff(head);
        if (sniffed == null) {
            throw new IllegalArgumentException("사진 파일(jpg·png·gif·webp·heic)만 올릴 수 있습니다.");
        }
        String ext = extensionOf(file.getOriginalFilename());
        if (ext == null || !TYPES.containsKey(ext)) {
            // 확장자가 없거나 사진 확장자가 아니면 내용 기준 확장자로 저장(.html 등은 절대 그대로 안 씀).
            ext = sniffed;
        }
        return new Checked(ext, TYPES.get(ext));
    }

    private static String extensionOf(String name) {
        if (name == null) return null;
        int slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
        String base = name.substring(slash + 1);
        int dot = base.lastIndexOf('.');
        if (dot < 0 || dot == base.length() - 1) return null;
        return base.substring(dot).toLowerCase(Locale.ROOT);
    }

    private static byte[] readHead(MultipartFile file) {
        try (InputStream in = file.getInputStream()) {
            return in.readNBytes(16);
        } catch (IOException e) {
            throw new IllegalArgumentException("파일을 읽지 못했습니다.");
        }
    }

    /** 매직 바이트로 판별한 확장자. 사진이 아니면 null. */
    static String sniff(byte[] b) {
        if (b == null || b.length < 4) return null;
        if (u(b[0]) == 0xFF && u(b[1]) == 0xD8 && u(b[2]) == 0xFF) return ".jpg";
        if (u(b[0]) == 0x89 && b[1] == 'P' && b[2] == 'N' && b[3] == 'G') return ".png";
        if (b[0] == 'G' && b[1] == 'I' && b[2] == 'F' && b[3] == '8') return ".gif";
        if (b[0] == 'B' && b[1] == 'M') return ".bmp";
        if (b.length >= 12 && b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F'
                && b[8] == 'W' && b[9] == 'E' && b[10] == 'B' && b[11] == 'P') return ".webp";
        // HEIC/HEIF: [4바이트 길이]["ftyp"][브랜드]
        if (b.length >= 12 && b[4] == 'f' && b[5] == 't' && b[6] == 'y' && b[7] == 'p') {
            String brand = new String(b, 8, 4, java.nio.charset.StandardCharsets.US_ASCII);
            if (brand.startsWith("hei") || brand.startsWith("hev") || brand.equals("mif1") || brand.equals("msf1")) {
                return ".heic";
            }
        }
        return null;
    }

    private static int u(byte x) { return x & 0xFF; }

    /** R2 키에 들어가는 폴더 이름(갤러리 카테고리 등)에 경로 문자가 섞였는지. */
    public static String safeKeySegment(String s, String label) {
        if (s == null || s.isBlank()) throw new IllegalArgumentException(label + " 값이 비어 있습니다.");
        String t = s.trim();
        if (t.contains("/") || t.contains("\\") || t.contains("..") || t.length() > 100) {
            throw new IllegalArgumentException(label + " 값이 올바르지 않습니다.");
        }
        return t;
    }
}
