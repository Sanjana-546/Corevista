package com.corevista.cvbackend.controller;

import com.corevista.cvbackend.dto.BillViewerResponse;
import com.corevista.cvbackend.dto.PurchaseBillResponse;
import com.corevista.cvbackend.model.AppUser;
import com.corevista.cvbackend.model.PurchaseBill;
import com.corevista.cvbackend.repository.AppUserRepository;
import com.corevista.cvbackend.repository.PurchaseBillRepository;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.MediaTypeFactory;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

@RestController
@RequestMapping("/api/bills")
public class PurchaseBillController {
    private static final Set<String> INLINE_BILL_CONTENT_TYPES = Set.of(
            MediaType.APPLICATION_PDF_VALUE,
            MediaType.IMAGE_JPEG_VALUE,
            MediaType.IMAGE_PNG_VALUE,
            MediaType.IMAGE_GIF_VALUE,
            "image/webp"
    );

    private final PurchaseBillRepository billRepository;
    private final AppUserRepository appUserRepository;
    private final Path uploadDirectory;
    private final Path billsDirectory;

    public PurchaseBillController(PurchaseBillRepository billRepository,
                                  AppUserRepository appUserRepository,
                                  @Value("${file.upload-dir:uploads}") String uploadDirectory) {
        this.billRepository = billRepository;
        this.appUserRepository = appUserRepository;
        this.uploadDirectory = Path.of(uploadDirectory).toAbsolutePath().normalize();
        this.billsDirectory = this.uploadDirectory.resolve("bills").normalize();
    }

    @GetMapping("/viewers")
    public ResponseEntity<?> listViewers(Authentication authentication) {
        if (!isAdmin(authentication)) {
            return forbidden();
        }
        List<BillViewerResponse> viewers = appUserRepository
                .findByRoleIgnoreCaseAndActiveTrueOrderByUsernameAsc("VIEWER")
                .stream()
                .map(viewer -> new BillViewerResponse(
                        viewer.getId(),
                        viewer.getUsername(),
                        viewer.getEmail(),
                        viewer.getCustomerName() == null || viewer.getCustomerName().isBlank()
                                ? viewer.getUsername() : viewer.getCustomerName()))
                .toList();
        return ResponseEntity.ok(viewers);
    }

    @GetMapping
    public ResponseEntity<?> listBills(
            @RequestParam(required = false) String search,
            @RequestParam(required = false) String billNumber,
            @RequestParam(required = false) String purchaseRef,
            @RequestParam(required = false) String vendorName,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate fromDate,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate toDate,
            Authentication authentication) {
        if (fromDate != null && toDate != null && fromDate.isAfter(toDate)) {
            return ResponseEntity.badRequest().body(Map.of("error", "fromDate must be on or before toDate"));
        }

        Long recipientUserId = null;
        if (isViewer(authentication)) {
            Optional<AppUser> viewer = getCurrentUser(authentication);
            if (viewer.isEmpty()) {
                return unauthorized();
            }
            recipientUserId = viewer.get().getId();
        } else if (!isAdmin(authentication)) {
            return forbidden();
        }

        List<PurchaseBillResponse> bills = billRepository.findBills(
                        recipientUserId, cleanFilter(search), cleanFilter(billNumber),
                        cleanFilter(purchaseRef), cleanFilter(vendorName), fromDate, toDate)
                .stream()
                .map(PurchaseBillController::toResponse)
                .toList();
        return ResponseEntity.ok(bills);
    }

    @GetMapping("/{id}/file")
    public ResponseEntity<?> getBillFile(@PathVariable Long id, Authentication authentication) {
        boolean admin = isAdmin(authentication);
        Optional<AppUser> viewer = isViewer(authentication) ? getCurrentUser(authentication) : Optional.empty();
        if (!admin && viewer.isEmpty()) {
            return isViewer(authentication) ? unauthorized() : forbidden();
        }

        Optional<PurchaseBill> billOptional = billRepository.findById(id);
        if (billOptional.isEmpty()) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("error", "Bill not found"));
        }
        PurchaseBill bill = billOptional.get();
        if (!admin && !Objects.equals(bill.getRecipientUserId(), viewer.get().getId())) {
            return forbidden();
        }

        Path filePath = resolveStoredFile(bill);
        if (filePath == null || !Files.isRegularFile(filePath)) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("error", "Bill file not found"));
        }
        Resource resource = new FileSystemResource(filePath);
        return ResponseEntity.ok()
                .contentType(parseMediaType(bill.getContentType()))
                .cacheControl(CacheControl.noStore())
                .header(HttpHeaders.CONTENT_DISPOSITION,
                        ContentDisposition.inline()
                                .filename(bill.getFileName(), StandardCharsets.UTF_8)
                                .build().toString())
                .header("X-Content-Type-Options", "nosniff")
                .body(resource);
    }

    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<?> uploadBill(
            @RequestParam("billNumber") String billNumber,
            @RequestParam(value = "purchaseRef", required = false) String purchaseRef,
            @RequestParam("vendorName") String vendorName,
            @RequestParam("billDate") @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate billDate,
            @RequestParam("amount") BigDecimal amount,
            @RequestParam("recipientUserId") Long recipientUserId,
            @RequestParam("file") MultipartFile file,
            Authentication authentication) {
        if (!isAdmin(authentication)) {
            return forbidden();
        }

        String cleanBillNumber = cleanFilter(billNumber);
        String cleanVendorName = cleanFilter(vendorName);
        String cleanPurchaseRef = cleanFilter(purchaseRef);
        if (cleanBillNumber == null || cleanBillNumber.length() > 120
                || cleanVendorName == null || cleanVendorName.length() > 180
                || (cleanPurchaseRef != null && cleanPurchaseRef.length() > 120)
                || billDate == null || amount == null || amount.signum() < 0) {
            return ResponseEntity.badRequest().body(Map.of(
                    "error", "Bill number, vendor, date, and non-negative amount are required; text fields must fit their limits"));
        }
        if (file == null || file.isEmpty()) {
            return ResponseEntity.badRequest().body(Map.of("error", "A non-empty bill file is required"));
        }
        Optional<AppUser> recipientOptional = appUserRepository.findById(recipientUserId);
        if (recipientOptional.isEmpty() || !recipientOptional.get().isActive()
                || !"VIEWER".equalsIgnoreCase(recipientOptional.get().getRole())) {
            return ResponseEntity.badRequest().body(Map.of("error", "Recipient must be an active viewer"));
        }

        String fileName = cleanOriginalFileName(file.getOriginalFilename());
        if (fileName.length() > 255) {
            return ResponseEntity.badRequest().body(Map.of("error", "File name must be 255 characters or fewer"));
        }
        String storedFileName = UUID.randomUUID() + safeExtension(fileName);
        try {
            Files.createDirectories(billsDirectory);
            Path destination = billsDirectory.resolve(storedFileName).normalize();
            if (!destination.startsWith(billsDirectory)) {
                return ResponseEntity.badRequest().body(Map.of("error", "Invalid file name"));
            }
            file.transferTo(destination);
            String contentType = detectContentType(destination, fileName, file.getContentType());
            if (!INLINE_BILL_CONTENT_TYPES.contains(contentType)) {
                Files.deleteIfExists(destination);
                return ResponseEntity.badRequest()
                        .body(Map.of("error", "Bill files must be PDF, JPEG, PNG, GIF, or WebP images"));
            }

            AppUser recipient = recipientOptional.get();
            PurchaseBill bill = new PurchaseBill();
            bill.setBillNumber(cleanBillNumber);
            bill.setPurchaseRef(cleanPurchaseRef);
            bill.setVendorName(cleanVendorName);
            bill.setBillDate(billDate);
            bill.setAmount(amount);
            bill.setFilePath("bills/" + storedFileName);
            bill.setFileName(fileName);
            bill.setContentType(contentType);
            bill.setUploadedBy(authentication.getName());
            bill.setRecipientUserId(recipient.getId());
            bill.setRecipientEmail(recipient.getEmail());
            PurchaseBill savedBill = billRepository.save(bill);
            return ResponseEntity.status(HttpStatus.CREATED).body(toResponse(savedBill));
        } catch (IOException exception) {
            return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                    .body(Map.of("error", "Failed to store bill file"));
        }
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<?> deleteBill(@PathVariable Long id, Authentication authentication) {
        if (!isAdmin(authentication)) {
            return forbidden();
        }
        Optional<PurchaseBill> billOptional = billRepository.findById(id);
        if (billOptional.isEmpty()) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("error", "Bill not found"));
        }
        PurchaseBill bill = billOptional.get();
        Path filePath = resolveStoredFile(bill);
        try {
            if (filePath != null) {
                Files.deleteIfExists(filePath);
            }
        } catch (IOException exception) {
            return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                    .body(Map.of("error", "Failed to remove bill file"));
        }
        billRepository.delete(bill);
        return ResponseEntity.ok(Map.of("message", "Bill deleted"));
    }

    private Optional<AppUser> getCurrentUser(Authentication authentication) {
        if (authentication == null || authentication.getName() == null) {
            return Optional.empty();
        }
        return appUserRepository.findByUsername(authentication.getName());
    }

    private boolean isAdmin(Authentication authentication) {
        return authentication != null && authentication.getAuthorities().stream()
                .anyMatch(authority -> "ROLE_ADMIN".equals(authority.getAuthority()));
    }

    private boolean isViewer(Authentication authentication) {
        return authentication != null && authentication.getAuthorities().stream()
                .anyMatch(authority -> "ROLE_VIEWER".equals(authority.getAuthority()));
    }

    private Path resolveStoredFile(PurchaseBill bill) {
        String filePath = bill.getFilePath();
        if (filePath == null || filePath.isBlank()) {
            return null;
        }
        try {
            Path relativePath = Path.of(filePath.replace('\\', '/'));
            if (relativePath.isAbsolute()) {
                return null;
            }
            Path resolved = relativePath.getNameCount() == 1
                    ? billsDirectory.resolve(relativePath).normalize()
                    : uploadDirectory.resolve(relativePath).normalize();
            return resolved.startsWith(billsDirectory) ? resolved : null;
        } catch (InvalidPathException exception) {
            return null;
        }
    }

    private String detectContentType(Path filePath, String fileName, String uploadedContentType) {
        String detected = MediaTypeFactory.getMediaType(fileName)
                .map(MediaType::toString)
                .orElse(null);
        if (detected != null) {
            return detected;
        }
        try {
            detected = Files.probeContentType(filePath);
        } catch (IOException ignored) {
            detected = null;
        }
        if (detected != null && !detected.isBlank()) {
            return detected;
        }
        try {
            return uploadedContentType == null || uploadedContentType.isBlank()
                    ? MediaType.APPLICATION_OCTET_STREAM_VALUE
                    : MediaType.parseMediaType(uploadedContentType).toString();
        } catch (IllegalArgumentException exception) {
            return MediaType.APPLICATION_OCTET_STREAM_VALUE;
        }
    }

    private static MediaType parseMediaType(String contentType) {
        try {
            return MediaType.parseMediaType(contentType);
        } catch (IllegalArgumentException | NullPointerException exception) {
            return MediaType.APPLICATION_OCTET_STREAM;
        }
    }

    private static String cleanOriginalFileName(String originalFileName) {
        String name = originalFileName == null ? "" : originalFileName.replace('\\', '/');
        int lastSlash = name.lastIndexOf('/');
        name = name.substring(lastSlash + 1).trim();
        return name.isBlank() ? "purchase-bill" : name;
    }

    private static String safeExtension(String fileName) {
        int dot = fileName.lastIndexOf('.');
        if (dot < 0 || dot == fileName.length() - 1) {
            return "";
        }
        String extension = fileName.substring(dot).toLowerCase();
        return extension.matches("\\.[a-z0-9]{1,10}") ? extension : "";
    }

    private static String cleanFilter(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        return value.trim();
    }

    private static PurchaseBillResponse toResponse(PurchaseBill bill) {
        return new PurchaseBillResponse(
                bill.getId(),
                bill.getBillNumber(),
                bill.getPurchaseRef(),
                bill.getVendorName(),
                bill.getAmount(),
                bill.getBillDate(),
                bill.getFileName(),
                bill.getContentType(),
                bill.getUploadedBy(),
                bill.getRecipientUserId(),
                bill.getRecipientEmail()
        );
    }

    private static ResponseEntity<Map<String, String>> unauthorized() {
        return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body(Map.of("error", "Unauthorized"));
    }

    private static ResponseEntity<Map<String, String>> forbidden() {
        return ResponseEntity.status(HttpStatus.FORBIDDEN).body(Map.of("error", "Forbidden"));
    }
}
