package com.example.backend.security;

import jakarta.servlet.http.HttpServletResponse;
import lombok.RequiredArgsConstructor;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.security.web.header.writers.ReferrerPolicyHeaderWriter;
import org.springframework.security.web.header.writers.StaticHeadersWriter;
import org.springframework.security.web.util.matcher.AnyRequestMatcher;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.CorsConfigurationSource;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;
import java.util.List;

@Configuration
@EnableWebSecurity
@EnableMethodSecurity
@RequiredArgsConstructor
public class SecurityConfig {

    private final JwtFilter jwtFilter;
    private final ReadOnlyKeyFilter readOnlyKeyFilter;
    private final RestAuthenticationEntryPoint restAuthenticationEntryPoint;

    @Bean
    public SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
        http
            // CSRF: 인증은 Authorization 헤더의 JWT(쿠키 아님) → 브라우저가 자동으로 실어 보내지 않으므로 CSRF 대상 아님.
            .csrf(csrf -> csrf.disable())
            // 보안 헤더(2026-12-17). nosniff·X-Frame-Options DENY·Cache-Control 은 Spring 기본값 유지.
            // HSTS: Railway 프록시 뒤라 요청이 http 로 보여 기본 설정으론 안 붙음 → 모든 요청에 강제.
            .headers(h -> h
                .httpStrictTransportSecurity(hsts -> hsts
                    .requestMatcher(AnyRequestMatcher.INSTANCE)
                    .includeSubDomains(true)
                    .maxAgeInSeconds(31536000))
                .referrerPolicy(r -> r.policy(ReferrerPolicyHeaderWriter.ReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN))
                .addHeaderWriter(new StaticHeadersWriter("Permissions-Policy",
                    "camera=(), microphone=(), geolocation=(), payment=()")))
            .cors(cors -> cors.configurationSource(corsConfigurationSource()))
            // 자격(JWT) 없음 → 401(entry point). 권한 부족(잘못된 role) → 403(access denied handler).
            // 둘 다 응답 본문에 상태를 직접 써 내려준다. 기본 AccessDeniedHandlerImpl 은
            // response.sendError(403) 을 호출하는데, 그러면 컨테이너가 /error 로 ERROR 디스패치를
            // 다시 태우고, OncePerRequestFilter 인 JwtFilter 가 그 디스패치에선 인증을 다시 안 달아
            // /error 가 익명 → anyRequest().authenticated() 에 걸려 401 로 덮여버린다. 직접 상태를
            // 써서 ERROR 디스패치 자체를 피해 의도한 403 을 그대로 노출한다(401 entry point 와 대칭).
            .exceptionHandling(ex -> ex
                .authenticationEntryPoint(restAuthenticationEntryPoint)
                .accessDeniedHandler((request, response, denied) -> {
                    response.setStatus(HttpServletResponse.SC_FORBIDDEN);
                    response.setContentType("application/json;charset=UTF-8");
                    response.getWriter().write(
                        "{\"status\":403,\"message\":\"접근 권한이 없습니다.\"}");
                }))
            .sessionManagement(sm -> sm.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .authorizeHttpRequests(auth -> auth
                // 공개 엔드포인트 (구체적인 경로 먼저!)
                .requestMatchers("/api/auth/login").permitAll()
                .requestMatchers("/api/public/**").permitAll()
                .requestMatchers(HttpMethod.GET, "/api/gallery/**").permitAll()
                .requestMatchers(HttpMethod.GET, "/api/notices/**").permitAll()
                .requestMatchers("/uploads/**").permitAll()

                // 관리자 전용
                .requestMatchers("/api/gallery/**").hasRole("ADMIN")
                .requestMatchers("/api/notices/**").hasRole("ADMIN")
                .requestMatchers("/api/admin/**").hasRole("ADMIN")

                // 안경 코딩 모드(HD사인 조회) — 읽기 전용 열쇠. GET 외에는 전부 차단.
                .requestMatchers(HttpMethod.GET, "/api/readonly/**").hasRole("READER")
                .requestMatchers("/api/readonly/**").denyAll()

                // 거래처 전용 (로그인 제외한 나머지)
                // 거래처 로그인·발주·견적·가입 폐기(2026-12-17) — 남은 주소가 있어도 전부 차단.
                .requestMatchers("/api/client/**").denyAll()

                .anyRequest().authenticated()
            )
            .addFilterBefore(jwtFilter, UsernamePasswordAuthenticationFilter.class)
            .addFilterBefore(readOnlyKeyFilter, UsernamePasswordAuthenticationFilter.class);
        return http.build();
    }

    @Bean
    public PasswordEncoder passwordEncoder() {
        return new BCryptPasswordEncoder();
    }

    @Bean
    public CorsConfigurationSource corsConfigurationSource() {
        CorsConfiguration config = new CorsConfiguration();
        config.setAllowedOrigins(List.of(
            "http://localhost:5173",
            "http://localhost:3000",
            "https://gusdn0236.github.io",
            "https://hdsigncraft.com",
            "https://www.hdsigncraft.com",
            "https://hdsign-production.up.railway.app"
        ));
        config.setAllowedMethods(List.of("GET", "POST", "PUT", "DELETE", "OPTIONS"));
        config.setAllowedHeaders(List.of("*"));
        config.setAllowCredentials(true);
        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/**", config);
        return source;
    }
}
