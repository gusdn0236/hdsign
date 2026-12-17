package com.example.backend.config;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.ResourceHandlerRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;
import java.nio.file.Path;
import java.nio.file.Paths;

@Configuration
public class WebConfig implements WebMvcConfigurer {

    // 보안(2026-12-17): 예전엔 @Value("") 라 uploadDir="" → 작업 폴더 /app 전체(app.jar 포함)가
    // /uploads/** 로 공개됐었다. 반드시 전용 업로드 폴더(application.properties upload.dir)만 가리킬 것.
    @Value("${upload.dir:uploads}")
    private String uploadDir;

    @Override
    public void addResourceHandlers(ResourceHandlerRegistry registry) {
        Path uploadPath = Paths.get(uploadDir).toAbsolutePath();
        String resourceLocation = "file:" + uploadPath + "/";

        registry.addResourceHandler("/uploads/**")
            .addResourceLocations(resourceLocation);
    }
}
