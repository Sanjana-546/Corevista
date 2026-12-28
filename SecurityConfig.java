package com.corevista.cvbackend.security;

import jakarta.servlet.http.HttpServletResponse;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.CorsConfigurationSource;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;

import java.util.List;

@Configuration
@EnableWebSecurity
@EnableMethodSecurity
public class SecurityConfig {

    private final JwtAuthFilter jwtAuthFilter;
    private final PortalRoleAuthFilter portalRoleAuthFilter;
    private final LocalDevelopmentAuthFilter localDevelopmentAuthFilter;

    public SecurityConfig(JwtAuthFilter jwtAuthFilter, PortalRoleAuthFilter portalRoleAuthFilter,
                          LocalDevelopmentAuthFilter localDevelopmentAuthFilter) {
        this.jwtAuthFilter = jwtAuthFilter;
        this.portalRoleAuthFilter = portalRoleAuthFilter;
        this.localDevelopmentAuthFilter = localDevelopmentAuthFilter;
    }

    @Bean
    public SecurityFilterChain securityFilterChain(HttpSecurity http) throws Exception {
        http
            .csrf(csrf -> csrf.disable())
            .cors(cors -> cors.configurationSource(corsConfigurationSource()))
            .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .authorizeHttpRequests(auth -> auth
                .requestMatchers(HttpMethod.OPTIONS, "/**").permitAll()
                .requestMatchers(HttpMethod.POST,
                        "/api/auth/login",
                        "/api/auth/signup/**",
                        "/api/auth/forgot-password/**",
                        "/api/auth/otp/**",
                        "/api/auth/request-otp",
                        "/api/access/login").permitAll()
                .requestMatchers("/error").permitAll()
                .requestMatchers("/api/admin/**", "/api/users/**", "/api/auth/register").hasRole("ADMIN")
                .requestMatchers("/api/customer/**").hasAnyRole("ADMIN", "CUSTOMER")

                .requestMatchers(HttpMethod.GET, "/api/bills/viewers").hasRole("ADMIN")
                .requestMatchers(HttpMethod.GET, "/api/bills", "/api/bills/**").hasAnyRole("ADMIN", "VIEWER")
                .requestMatchers(HttpMethod.POST, "/api/bills").hasRole("ADMIN")
                .requestMatchers(HttpMethod.DELETE, "/api/bills", "/api/bills/**").hasRole("ADMIN")
                .requestMatchers("/api/bills", "/api/bills/**").hasRole("ADMIN")

                .requestMatchers(HttpMethod.GET, "/api/auth/me")
                    .hasAnyRole("ADMIN", "ANALYST", "VIEWER", "COMPANY", "CUSTOMER")
                .requestMatchers(HttpMethod.GET, "/api/dashboard/**", "/api/datasets/**", "/api/reports/**")
                    .hasAnyRole("ADMIN", "ANALYST", "VIEWER")
                .requestMatchers(HttpMethod.GET, "/api/**")
                    .hasAnyRole("ADMIN", "ANALYST", "COMPANY", "CUSTOMER")
                .requestMatchers(HttpMethod.POST, "/api/datasets/**", "/api/market-factors/**",
                        "/api/warehouses/**", "/api/drivers/**", "/api/reports/**")
                    .hasAnyRole("ADMIN", "ANALYST")
                .requestMatchers(HttpMethod.PUT, "/api/datasets/**", "/api/market-factors/**",
                        "/api/warehouses/**", "/api/drivers/**", "/api/reports/**")
                    .hasAnyRole("ADMIN", "ANALYST")
                .requestMatchers(HttpMethod.DELETE, "/api/**").hasRole("ADMIN")
                .requestMatchers("/api/**").hasRole("ADMIN")
                .anyRequest().authenticated()
            )
            .exceptionHandling(exceptions -> exceptions
                .authenticationEntryPoint((request, response, exception) -> {
                    response.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
                    response.setContentType(MediaType.APPLICATION_JSON_VALUE);
                    response.getWriter().write("{\"error\":\"Unauthorized\"}");
                })
                .accessDeniedHandler((request, response, exception) -> {
                    response.setStatus(HttpServletResponse.SC_FORBIDDEN);
                    response.setContentType(MediaType.APPLICATION_JSON_VALUE);
                    response.getWriter().write("{\"error\":\"Forbidden\"}");
                })
            )
            .addFilterBefore(jwtAuthFilter, UsernamePasswordAuthenticationFilter.class)
            .addFilterAfter(portalRoleAuthFilter, JwtAuthFilter.class)
            .addFilterAfter(localDevelopmentAuthFilter, PortalRoleAuthFilter.class);

        return http.build();
    }

    @Bean
    public FilterRegistrationBean<LocalDevelopmentAuthFilter> localDevelopmentAuthFilterRegistration() {
        FilterRegistrationBean<LocalDevelopmentAuthFilter> registration = new FilterRegistrationBean<>();
        registration.setFilter(localDevelopmentAuthFilter);
        registration.setEnabled(false);
        return registration;
    }

    @Bean
    public PasswordEncoder passwordEncoder() {
        return new BCryptPasswordEncoder();
    }

    @Bean
    public CorsConfigurationSource corsConfigurationSource() {
        CorsConfiguration config = new CorsConfiguration();
        config.setAllowedOrigins(List.of(
                "http://localhost:5173", "http://127.0.0.1:5173",
                "http://localhost:5174", "http://127.0.0.1:5174"));
        config.setAllowedMethods(List.of("GET", "POST", "PUT", "DELETE", "OPTIONS"));
        config.setAllowedHeaders(List.of("*"));
        config.setAllowCredentials(true);

        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/**", config);
        return source;
    }
}
