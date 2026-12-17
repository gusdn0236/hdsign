package com.example.backend.security;

import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockMultipartFile;

import java.nio.charset.StandardCharsets;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class ImageUploadValidatorTest {

    private static byte[] jpeg() { return new byte[]{(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, (byte) 0xE0, 0, 0x10, 'J', 'F', 'I', 'F', 0, 0, 0, 0, 0, 0}; }

    @Test
    void jpegPassesAndContentTypeIsServerDecided() {
        var f = new MockMultipartFile("files", "photo.JPG", "text/html", jpeg());
        var c = ImageUploadValidator.check(f);
        assertThat(c.extension()).isEqualTo(".jpg");
        assertThat(c.contentType()).isEqualTo("image/jpeg");
    }

    @Test
    void htmlRenamedAsJpgIsRejected() {
        var f = new MockMultipartFile("files", "x.jpg", "image/jpeg",
                "<html><script>alert(1)</script></html>".getBytes(StandardCharsets.UTF_8));
        assertThatThrownBy(() -> ImageUploadValidator.check(f)).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void svgIsRejected() {
        var f = new MockMultipartFile("files", "x.svg", "image/svg+xml",
                "<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>".getBytes(StandardCharsets.UTF_8));
        assertThatThrownBy(() -> ImageUploadValidator.check(f)).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void realImageWithHtmlExtensionIsStoredAsImageExtension() {
        var f = new MockMultipartFile("files", "evil.html", "text/html", jpeg());
        assertThat(ImageUploadValidator.check(f).extension()).isEqualTo(".jpg");
    }

    @Test
    void heicIsAccepted() {
        byte[] b = {0, 0, 0, 0x18, 'f', 't', 'y', 'p', 'h', 'e', 'i', 'c', 0, 0, 0, 0};
        var f = new MockMultipartFile("files", "IMG_0001.HEIC", "image/heic", b);
        assertThat(ImageUploadValidator.check(f).contentType()).isEqualTo("image/heic");
    }

    @Test
    void keySegmentRejectsPathCharacters() {
        assertThatThrownBy(() -> ImageUploadValidator.safeKeySegment("../orders", "카테고리"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThat(ImageUploadValidator.safeKeySegment("galva", "카테고리")).isEqualTo("galva");
    }
}
