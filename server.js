import "dotenv/config";

import cors from "cors";
import express from "express";
import mysql from "mysql2/promise";
import { Resend } from "resend";
import twilio from "twilio";
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { URL } from "node:url";

const app = express();
const port = Number.parseInt(process.env.OTP_PORT || "8001", 10);
const authBackendBase = process.env.AUTH_BACKEND_BASE || "http://localhost:8000/api/auth";
const selfServiceRoles = new Set(["analyst", "viewer"]);
const channels = new Set(["email", "sms"]);
const purposes = new Set(["signup", "forgot_password"]);
let pool;

app.use(cors());
app.use(express.json({ limit: "32kb" }));

app.get("/health", (_request, response) => {
    response.json({ ok: true });
});

app.post("/api/auth/otp/send", async (request, response) => {
    let connection;
    let transactionStarted = false;
    try {
        const role = normalizeRole(request.body?.role);
        const channel = normalizeChannel(request.body?.channel);
        const purpose = normalizePurpose(request.body?.purpose);
        const destination = normalizeDestination(request.body?.destination, channel);
        requirePepper();
        validateProviderConfig(channel);

        connection = await getPool().getConnection();
        await connection.beginTransaction();
        transactionStarted = true;

        await validateAccountEligibility(connection, role, channel, destination, purpose);
        const [latestRows] = await connection.execute(
            `SELECT TIMESTAMPDIFF(SECOND, created_at, UTC_TIMESTAMP()) AS age_seconds
             FROM otp_verifications
             WHERE role = ? AND destination = ? AND purpose = ?
             ORDER BY id DESC LIMIT 1 FOR UPDATE`,
            [role, destination, purpose]
        );
        if (latestRows.length && Number(latestRows[0].age_seconds) < 60) {
            const resendAfterSeconds = Math.max(1, 60 - Number(latestRows[0].age_seconds));
            await connection.rollback();
            transactionStarted = false;
            response.status(429).json({
                error: `Please wait ${resendAfterSeconds} seconds before requesting another OTP.`,
                resendAfterSeconds
            });
            return;
        }

        await connection.execute(
            `UPDATE otp_verifications
             SET consumed_at = UTC_TIMESTAMP()
             WHERE role = ? AND destination = ? AND purpose = ? AND consumed_at IS NULL`,
            [role, destination, purpose]
        );

        const otp = String(randomInt(100000, 999999));
        const codeHash = hashSecret(otp);
        await connection.execute(
            `INSERT INTO otp_verifications
                (role, channel, destination, purpose, code_hash, attempts, expires_at, consumed_at)
             VALUES (?, ?, ?, ?, ?, 0, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 5 MINUTE), NULL)`,
            [role, channel, destination, purpose, codeHash]
        );

        await deliverOtp(channel, destination, otp);
        await connection.commit();
        transactionStarted = false;
        response.json({ ok: true, expiresInSeconds: 300, resendAfterSeconds: 60 });
    } catch (error) {
        if (transactionStarted && connection) {
            await connection.rollback().catch(() => {});
        }
        if (error instanceof ApiError) {
            response.status(error.status).json({ error: error.message });
            return;
        }
        if (error instanceof DeliveryError) {
            response.status(502).json({ error: error.message });
            return;
        }
        console.error("OTP send failed.");
        response.status(500).json({ error: "OTP storage or configuration is unavailable." });
    } finally {
        connection?.release();
    }
});

app.post("/api/auth/otp/verify", async (request, response) => {
    let connection;
    let transactionStarted = false;
    try {
        const role = normalizeRole(request.body?.role);
        const purpose = normalizePurpose(request.body?.purpose);
        const destination = normalizeDestinationWithoutChannel(request.body?.destination);
        const otp = typeof request.body?.otp === "string" ? request.body.otp.trim() : "";
        requirePepper();

        connection = await getPool().getConnection();
        await connection.beginTransaction();
        transactionStarted = true;
        const [rows] = await connection.execute(
            `SELECT id, code_hash, attempts, expires_at, consumed_at
             FROM otp_verifications
             WHERE role = ? AND destination = ? AND purpose = ? AND consumed_at IS NULL
             ORDER BY id DESC LIMIT 1 FOR UPDATE`,
            [role, destination, purpose]
        );
        const verification = rows[0];
        if (!verification) {
            await connection.rollback();
            transactionStarted = false;
            response.status(400).json({ error: "No active OTP was found. Request a new code." });
            return;
        }

        if (new Date(verification.expires_at).getTime() <= Date.now()) {
            await connection.execute(
                "UPDATE otp_verifications SET consumed_at = UTC_TIMESTAMP() WHERE id = ?",
                [verification.id]
            );
            await connection.commit();
            transactionStarted = false;
            response.status(400).json({ error: "OTP has expired. Request a new code." });
            return;
        }

        if (verification.attempts >= 5) {
            await connection.rollback();
            transactionStarted = false;
            response.status(429).json({ error: "Too many incorrect OTP attempts. Request a new code." });
            return;
        }

        if (!/^\d{6}$/.test(otp) || !matchesHash(hashSecret(otp), verification.code_hash)) {
            const attempts = verification.attempts + 1;
            await connection.execute(
                "UPDATE otp_verifications SET attempts = ? WHERE id = ?",
                [attempts, verification.id]
            );
            await connection.commit();
            transactionStarted = false;
            if (attempts >= 5) {
                response.status(429).json({ error: "Too many incorrect OTP attempts. Request a new code." });
            } else {
                response.status(400).json({ error: "Invalid OTP." });
            }
            return;
        }

        const verificationToken = randomBytes(32).toString("base64url");
        await connection.execute(
            `UPDATE otp_verifications
             SET consumed_at = UTC_TIMESTAMP(),
                 expires_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 5 MINUTE),
                 code_hash = ?
             WHERE id = ? AND consumed_at IS NULL`,
            [hashSecret(verificationToken), verification.id]
        );
        await connection.commit();
        transactionStarted = false;
        response.json({ verificationToken, expiresInSeconds: 300 });
    } catch (error) {
        if (transactionStarted && connection) {
            await connection.rollback().catch(() => {});
        }
        if (error instanceof ApiError) {
            response.status(error.status).json({ error: error.message });
            return;
        }
        console.error("OTP verification failed.");
        response.status(500).json({ error: "OTP storage or configuration is unavailable." });
    } finally {
        connection?.release();
    }
});

app.post("/api/auth/signup/verify", (request, response) => {
    proxyAccountCompletion("/signup/verify", request, response);
});

app.post("/api/auth/forgot-password/reset", (request, response) => {
    proxyAccountCompletion("/forgot-password/reset", request, response);
});

app.use((error, _request, response, _next) => {
    if (error instanceof SyntaxError && "body" in error) {
        response.status(400).json({ error: "Request body must be valid JSON." });
        return;
    }
    response.status(500).json({ error: "Unexpected OTP server error." });
});

function normalizeRole(value) {
    const role = typeof value === "string" ? value.trim().toLowerCase() : "";
    if (!selfServiceRoles.has(role)) {
        throw new ApiError(403, "Self-service authentication is only available to Analyst and Viewer accounts.");
    }
    return role;
}

function normalizeChannel(value) {
    const channel = typeof value === "string" ? value.trim().toLowerCase() : "";
    if (!channels.has(channel)) {
        throw new ApiError(400, "Channel must be email or sms.");
    }
    return channel;
}

function normalizePurpose(value) {
    const purpose = typeof value === "string" ? value.trim().toLowerCase() : "";
    if (!purposes.has(purpose)) {
        throw new ApiError(400, "Purpose must be signup or forgot_password.");
    }
    return purpose;
}

function normalizeDestination(value, channel) {
    if (typeof value !== "string" || !value.trim()) {
        throw new ApiError(400, "Email or phone number is required.");
    }
    let destination = value.trim();
    if (channel === "email") {
        destination = destination.toLowerCase();
        if (destination.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destination)) {
            throw new ApiError(400, "Enter a valid email address.");
        }
    } else {
        destination = destination.replace(/[\s()-]/g, "");
        if (!/^\+[1-9]\d{7,14}$/.test(destination)) {
            throw new ApiError(400, "Enter a phone number in international format, such as +14155550123.");
        }
    }
    return destination;
}

function normalizeDestinationWithoutChannel(value) {
    if (typeof value !== "string" || !value.trim()) {
        throw new ApiError(400, "Email or phone number is required.");
    }
    const destination = value.trim();
    return normalizeDestination(destination, destination.includes("@") ? "email" : "sms");
}

function requirePepper() {
    if (!process.env.OTP_PEPPER?.trim()) {
        throw new ApiError(500, "OTP service is not configured. Set OTP_PEPPER.");
    }
}

function hashSecret(value) {
    return createHash("sha256")
        .update(`${process.env.OTP_PEPPER}:${value}`, "utf8")
        .digest("hex");
}

function matchesHash(candidate, stored) {
    if (typeof stored !== "string" || !/^[a-f\d]{64}$/i.test(stored)) {
        return false;
    }
    return timingSafeEqual(Buffer.from(candidate, "hex"), Buffer.from(stored, "hex"));
}

function validateProviderConfig(channel) {
    if (channel === "email" && (!process.env.RESEND_API_KEY || !process.env.MAIL_FROM)) {
        throw new ApiError(500, "Email delivery is not configured. Set RESEND_API_KEY and MAIL_FROM.");
    }
    if (channel === "sms"
        && (!process.env.TWILIO_SID || !process.env.TWILIO_TOKEN || !process.env.TWILIO_FROM)) {
        throw new ApiError(500, "SMS delivery is not configured. Set TWILIO_SID, TWILIO_TOKEN, and TWILIO_FROM.");
    }
}

async function deliverOtp(channel, destination, otp) {
    const text = `Your Corevista verification code is ${otp}. It expires in 5 minutes.`;
    try {
        if (channel === "email") {
            const resend = new Resend(process.env.RESEND_API_KEY);
            const result = await resend.emails.send({
                from: process.env.MAIL_FROM,
                to: destination,
                subject: "Your Corevista verification code",
                text
            });
            if (result.error) {
                throw new Error("Resend rejected the email.");
            }
            return;
        }

        const client = twilio(process.env.TWILIO_SID, process.env.TWILIO_TOKEN);
        await client.messages.create({
            body: text,
            from: process.env.TWILIO_FROM,
            to: destination
        });
    } catch {
        throw new DeliveryError(channel === "email"
            ? "Email delivery failed. Check the Resend configuration and try again."
            : "SMS delivery failed. Check the Twilio configuration and try again.");
    }
}

function getPool() {
    if (!pool) {
        const connectionString = process.env.DB_URL || process.env.DATABASE_URL;
        if (!connectionString) {
            throw new ApiError(500, "OTP database is not configured. Set DB_URL.");
        }

        let url;
        try {
            url = new URL(connectionString.replace(/^jdbc:/i, ""));
        } catch {
            throw new ApiError(500, "DB_URL is invalid.");
        }
        const database = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
        const username = process.env.DB_USERNAME || decodeURIComponent(url.username);
        const password = process.env.DB_PASSWORD || decodeURIComponent(url.password);
        if (!url.hostname || !database || !username || !password) {
            throw new ApiError(500, "OTP database configuration is incomplete.");
        }

        const requiresSsl = url.searchParams.get("sslMode")?.toUpperCase() === "REQUIRED"
            || url.searchParams.get("ssl")?.toLowerCase() === "true";
        pool = mysql.createPool({
            host: url.hostname,
            port: Number(url.port || 3306),
            user: username,
            password,
            database,
            ssl: requiresSsl ? {
                rejectUnauthorized: true,
                ca: process.env.DB_SSL_CA || undefined
            } : undefined,
            waitForConnections: true,
            connectionLimit: 5,
            timezone: "Z"
        });
    }
    return pool;
}

async function validateAccountEligibility(connection, role, channel, destination, purpose) {
    const destinationPredicate = channel === "email"
        ? "LOWER(email) = LOWER(?)"
        : "phone_number = ?";
    const [rows] = await connection.execute(
        `SELECT id FROM app_users
         WHERE ${destinationPredicate} AND UPPER(role) = UPPER(?) AND enabled = TRUE
         LIMIT 1`,
        [destination, role]
    );
    if (purpose === "forgot_password" && rows.length === 0) {
        throw new ApiError(403, "Unable to process this request for the selected portal and account.");
    }
    if (purpose === "signup") {
        const [existing] = await connection.execute(
            `SELECT id FROM app_users WHERE ${destinationPredicate} LIMIT 1`,
            [destination]
        );
        if (existing.length) {
            throw new ApiError(409, "Email or phone number is already registered.");
        }
    }
}

async function proxyAccountCompletion(path, request, response) {
    try {
        normalizeRole(request.body?.role);
        const upstream = await fetch(`${authBackendBase}${path}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(request.body),
            signal: AbortSignal.timeout(10000)
        });
        const body = await upstream.text();
        response.status(upstream.status)
            .type(upstream.headers.get("content-type")?.includes("json") ? "application/json" : "text/plain")
            .send(body || "{}");
    } catch {
        response.status(502).json({ error: "Account service on port 8000 is unavailable." });
    }
}

class ApiError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

class DeliveryError extends Error {}

if (process.argv[1] && new URL(import.meta.url).pathname.endsWith(process.argv[1].replaceAll("\\", "/").split("/").at(-1))) {
    app.listen(port, () => {
        console.log(`Corevista OTP server listening on port ${port}`);
    });
}

export { app };
