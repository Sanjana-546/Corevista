const API_BASE = "http://localhost:8000";
const savedToken = localStorage.getItem("cv_jwt");
const savedRole = localStorage.getItem("cv_role");
const routeRoleMatch = window.location.pathname.match(/^\/(admin|analyst|viewer)(?:\/|$)/i);
const scopedRoute = routeRoleMatch
    ? window.location.pathname.replace(/^\/(admin|analyst|viewer)/i, "").toLowerCase() || "/"
    : "";
const routePath = scopedRoute || window.location.pathname.toLowerCase();
const hashRoute = window.location.hash.toLowerCase();
const disallowedPath = savedRole === "VIEWER"
    ? ["/upload", "/warehouse", "/market", "/operations", "/operations-portal.html", "/analytics", "/sales-forecast.html", "/admin"]
        .some((path) => routePath === path || routePath.startsWith(`${path}/`))
    : savedRole === "ANALYST"
        ? ["/admin", "/analytics", "/sales-forecast.html", "/warehouse", "/operations", "/operations-portal.html"]
            .some((path) => routePath === path || routePath.startsWith(`${path}/`))
        : false;
const disallowedHash = savedRole === "VIEWER"
    ? ["#datasetsview", "#explorerview", "#warehousedriversview", "#marketstudiosection", "#profileview", "#tableausection"]
        .includes(hashRoute)
    : savedRole === "ANALYST"
        ? ["#profileview", "#tableausection", "#warehousedriversview", "#purchasebillsview"].includes(hashRoute)
        : false;

if (!savedToken || !savedRole) {
    window.location.replace("/login");
} else if (!["ADMIN", "ANALYST", "VIEWER"].includes(savedRole)
    || (routeRoleMatch && savedRole !== routeRoleMatch[1].toUpperCase())
    || disallowedPath || disallowedHash) {
    window.history.replaceState(null, "", "/dashboard");
}

const state = {
    token: localStorage.getItem("cv_jwt") || "",
    username: localStorage.getItem("cv_username") || "",
    role: localStorage.getItem("cv_role") || "",
    email: localStorage.getItem("cv_email") || "",
    authValid: null,
    rawRows: [],
    baselineRows: [],
    filteredRows: [],
    columns: [],
    visibleColumns: [],
    numericCols: [],
    categoryCols: [],
    datasets: [],
    activeDatasetId: "",
    activeDatasetName: "",
    lastUpload: null,
    reports: [],
    reportsStorageMode: "remote",
    reportsLoading: false,
    purchaseBills: [],
    purchaseBillsRequestId: 0,
    purchaseBillViewersRequestId: 0,
    purchaseBillViewers: [],
    purchaseBillFileRequestId: 0,
    purchaseBillObjectUrl: null,
    tableauUrl: "",
    sortCol: null,
    sortAsc: true,
    currentPage: 1,
    pageSize: 100,
    lastFocusedRow: null,
    emptyTableMessage: "Load a dataset to inspect its rows.",
    syncTimer: null,
    rowsLoading: false,
    refreshPending: false,
    marketDate: "",
    marketMode: "baseline",
    marketFactors: {
        bagPriceDeltaPct: 0,
        freightDeltaPct: 0,
        mfgCostDeltaPct: 0,
        storageCostDeltaPct: 0,
        demandDeltaPct: 0
    },
    marketBaselineRows: [],
    previousMarketRows: [],
    marketRequestSequence: 0,
    marketDebounceTimer: null,
    overallInsightsAnomalyKey: ""
};

const el = (id) => document.getElementById(id);

function applyRoleVisibility() {
    const tabsByRole = {
        VIEWER: ["dashboard", "purchase-bills", "reports"],
        ANALYST: ["dashboard", "datasets", "overall-summary", "market-studio", "analytics-studio", "reports"],
        ADMIN: ["dashboard", "datasets", "explorer", "overall-summary", "market-studio",
            "analytics-studio", "warehouse-drivers", "tableau", "purchase-bills", "reports", "profile", "user-management"]
    };
    const visibleTabs = new Set(tabsByRole[state.role] || []);
    document.querySelectorAll(".sidebar-link").forEach((link) => {
        if (!visibleTabs.has(link.dataset.view)) link.remove();
    });

    el("billAdminTools").hidden = state.role !== "ADMIN";
    const viewer = state.role === "VIEWER";
    if (viewer) {
        document.querySelectorAll("[data-market-controls], [data-market-kpis]").forEach((section) => section.remove());
        el("manageDatasetsBtn").closest(".dataset-manage-card").hidden = true;
        el("emptyDatasetPrompt").hidden = true;
        el("syncTodayDataBtn").hidden = true;
        el("syncBtn").hidden = true;
        el("assistantQuestionForm").closest(".dataset-assistant").hidden = true;
    }
}

applyRoleVisibility();

function setStatus(msg, isError = false) {
    const bar = el("statusBar");
    el("statusText").textContent = msg;
    bar.classList.toggle("error", isError);
}

function updateAuthUI() {
    const badge = el("authBadge");
    const canWrite = ["ADMIN", "ANALYST"].includes(state.role);
    const isAdmin = state.role === "ADMIN";
    if (state.token) {
        badge.textContent = state.role || (state.authValid === false ? "Session expired" : "Signed in");
        badge.classList.toggle("online", state.authValid === true);
    } else {
        badge.textContent = "Local workspace";
        badge.classList.remove("online");
    }
    el("openLoginBtn").hidden = Boolean(state.token);
    el("logoutBtn").hidden = !state.token;
    el("switchPortalBtn").hidden = !state.token;
    el("adminUsersLink").hidden = !isAdmin;
    el("currentUsername").textContent = state.username;
    el("userGreeting").textContent = state.username ? "Welcome back," : "Welcome";
    el("uploadBtn").disabled = !state.token || !canWrite;
    el("refreshBtn").disabled = !state.token;
    el("syncTodayDataBtn").disabled = !state.token || !canWrite || !el("datasetId").value;
    el("syncBtn").disabled = !state.token || !canWrite;
    el("loadHistoryDatasetBtn").disabled = !state.token || !state.datasets.length;
    el("loadDatasetIdBtn").disabled = !state.token;
    el("datasetId").disabled = !state.token || !state.datasets.length;
    el("explorerRefreshBtn").disabled = !state.token || !el("datasetId").value;
    el("uploadForm").hidden = !canWrite;
    el("reportForm").hidden = !canWrite;
    document.querySelectorAll(".market-save-button").forEach((button) => {
        button.disabled = !state.token || !canWrite || !el("datasetId").value;
    });
    document.querySelectorAll("[data-import-market-rates]").forEach((button) => {
        button.hidden = !canWrite;
        button.disabled = !state.token || !canWrite || !el("datasetId").value;
    });
    document.querySelectorAll("[data-reset-market-rates]").forEach((button) => {
        button.hidden = !isAdmin;
    });
}

async function login(username, password) {
    const res = await fetch(`${API_BASE}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password, expectedRole: state.role })
    });
    if (!res.ok) {
        const message = await responseError(res);
        throw new Error(res.status === 401
            ? "The username/email or password is incorrect."
            : `Unable to sign in (HTTP ${res.status}): ${message}`);
    }
    const data = await res.json();
    const token = data.token || data.accessToken || "";
    if (!token) throw new Error("No JWT token returned in login response.");
    state.token = token;
    state.username = data.username || username;
    state.role = data.role || state.role;
    state.email = "";
    state.authValid = null;
    localStorage.setItem("cv_jwt", token);
    localStorage.setItem("cv_username", state.username);
    localStorage.setItem("cv_role", state.role);
    localStorage.removeItem("cv_email");
    updateAuthUI();
}

async function responseError(response) {
    const body = await response.text();
    if (body) {
        try {
            const parsed = JSON.parse(body);
            return parsed.error || parsed.message || body;
        } catch {
            return body;
        }
    }
    return response.statusText || "Request failed";
}

const MARKET_FACTOR_KEYS = [
    "bagPriceDeltaPct",
    "freightDeltaPct",
    "mfgCostDeltaPct",
    "storageCostDeltaPct",
    "demandDeltaPct"
];

function rowDate(row) {
    const key = Object.keys(row || {}).find((column) => column.toLowerCase() === "date");
    const value = key ? row[key] : "";
    const text = value === null || value === undefined ? "" : String(value).trim();
    return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : "";
}

function latestMarketDate(rows) {
    return rows.map(rowDate).filter(Boolean).sort().pop() || "";
}

function baselineRowsForScenario() {
    return [...state.baselineRows];
}

function previousMarketDate(date) {
    if (!date) return "";
    const parsed = new Date(`${date}T12:00:00Z`);
    if (Number.isNaN(parsed.getTime())) return "";
    parsed.setUTCDate(parsed.getUTCDate() - 1);
    return parsed.toISOString().slice(0, 10);
}

function setMarketStatus(message, isError = false, showRecovery = false) {
    document.querySelectorAll("[data-market-status]").forEach((status) => {
        status.textContent = message;
        status.classList.toggle("error", isError);
        const actions = status.closest("[data-market-controls]")?.querySelector("[data-market-actions]");
        if (actions) actions.hidden = !showRecovery;
    });
}

function renderMarketControls() {
    document.querySelectorAll("[data-market-date]").forEach((input) => {
        input.value = state.marketDate;
    });
    document.querySelectorAll("[data-market-mode]").forEach((select) => {
        select.value = state.marketMode;
    });
    document.querySelectorAll("[data-market-factor]").forEach((input) => {
        const key = input.dataset.marketFactor;
        input.value = String(state.marketFactors[key] ?? 0);
        input.disabled = state.marketMode !== "custom";
    });
    document.querySelectorAll("[data-market-output]").forEach((output) => {
        const key = output.dataset.marketOutput;
        const value = Number(state.marketFactors[key] ?? 0);
        output.textContent = `${value > 0 ? "+" : ""}${value}%`;
    });
    document.querySelectorAll(".market-save-button").forEach((button) => {
        button.disabled = !state.token || !["ADMIN", "ANALYST"].includes(state.role) || !el("datasetId").value;
    });
    document.querySelectorAll("[data-import-market-rates]").forEach((button) => {
        button.hidden = !["ADMIN", "ANALYST"].includes(state.role);
        button.disabled = !state.token || !["ADMIN", "ANALYST"].includes(state.role) || !el("datasetId").value;
    });
}

function marketRequestBody(date) {
    return {
        date,
        ...Object.fromEntries(MARKET_FACTOR_KEYS.map((key) => [key, Number(state.marketFactors[key] || 0)])),
        segmentOverrides: {}
    };
}

async function fetchMarketRows(datasetId, date, mode) {
    const headers = { Authorization: `Bearer ${state.token}` };
    let response;
    if (mode === "feed") {
        const query = new URLSearchParams({ date });
        response = await fetch(
            `${API_BASE}/api/datasets/${encodeURIComponent(datasetId)}/dynamic-rows?${query}`,
            { cache: "no-store", headers }
        );
    } else {
        response = await fetch(`${API_BASE}/api/datasets/${encodeURIComponent(datasetId)}/simulate`, {
            method: "POST",
            cache: "no-store",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify(marketRequestBody(date))
        });
    }
    if (!response.ok) {
        const error = new Error(`Market data request failed (HTTP ${response.status}): ${await responseError(response)}`);
        error.status = response.status;
        throw error;
    }
    const payload = await response.json();
    if (!Array.isArray(payload.rows)) {
        throw new Error("The market API returned an unexpected rows response.");
    }
    return payload;
}

async function applyMarketMode() {
    renderMarketControls();
    state.marketBaselineRows = baselineRowsForScenario();
    const datasetId = el("datasetId").value;
    const requestId = ++state.marketRequestSequence;

    if (state.marketMode === "baseline") {
        state.marketFactors = Object.fromEntries(MARKET_FACTOR_KEYS.map((key) => [key, 0]));
        state.rawRows = state.marketBaselineRows;
        state.previousMarketRows = baselineRowsForScenario();
        state.emptyTableMessage = state.rawRows.length
            ? "No rows match the current search."
            : `No rows were found for ${state.marketDate}.`;
        renderMarketControls();
        applyFilterAndSort();
        updateDatasetSummary();
        setMarketStatus(`Baseline · showing all ${state.rawRows.length.toLocaleString()} rows · scenario date ${state.marketDate || "not set"}.`);
        setStatus(`Baseline values · ${state.rawRows.length.toLocaleString()} rows · scenario date ${state.marketDate || "not set"}.`);
        return true;
    }

    if (!datasetId || !state.token) {
        state.rawRows = [];
        state.previousMarketRows = baselineRowsForScenario();
        state.emptyTableMessage = "Log in and select a dataset to load market outputs.";
        applyFilterAndSort();
        setMarketStatus("Log in and select a dataset to load market outputs.", true);
        return false;
    }

    setMarketStatus("Loading selected-day market outputs…");
    try {
        const currentDate = state.marketDate;
        const previousDate = previousMarketDate(currentDate);
        const currentPromise = fetchMarketRows(datasetId, currentDate, state.marketMode);
        const previousPromise = previousDate
            ? fetchMarketRows(datasetId, previousDate, state.marketMode).catch(() => null)
            : Promise.resolve(null);
        const [payload, previousPayload] = await Promise.all([currentPromise, previousPromise]);
        if (requestId !== state.marketRequestSequence
            || datasetId !== el("datasetId").value
            || !state.token) return false;

        state.marketFactors = Object.fromEntries(
            MARKET_FACTOR_KEYS.map((key) => [key, Number(payload.factors?.[key] ?? state.marketFactors[key] ?? 0)])
        );
        state.marketBaselineRows = payload.rows.map((row) => row.baselineValues).filter(Boolean);
        state.rawRows = payload.rows.map((row) => row.dynamicValues).filter(Boolean);
        state.previousMarketRows = previousPayload
            ? previousPayload.rows.map((row) => row.dynamicValues).filter(Boolean)
            : [];
        state.emptyTableMessage = state.rawRows.length
            ? "No rows match the current search."
            : `No rows were found for ${currentDate}.`;
        renderMarketControls();
        applyFilterAndSort();
        updateDatasetSummary(payload.dataset_name || "");
        const modeLabel = payload.mode === "saved"
            ? "Saved market snapshot"
            : payload.mode === "custom-simulation"
                ? "Custom market simulation"
                : "Daily market feed";
        setMarketStatus(`${modeLabel} · ${state.rawRows.length.toLocaleString()} rows · scenario date ${currentDate}.`);
        setStatus(`${modeLabel} · ${state.rawRows.length.toLocaleString()} rows · scenario date ${currentDate}.`);
        return true;
    } catch (error) {
        if (requestId !== state.marketRequestSequence) return false;
        state.rawRows = state.marketBaselineRows;
        state.previousMarketRows = baselineRowsForScenario();
        state.emptyTableMessage = "No baseline rows are available for this date.";
        applyFilterAndSort();
        updateDatasetSummary();
        if (error.status === 401) {
            logoutUser("Your session expired. Sign in again to continue.");
            return false;
        }
        if (error.status === 403) {
            state.authValid = true;
            updateAuthUI();
            const message = `You are signed in, but cannot access Dataset #${datasetId}. Choose a dataset listed in your account. Baseline rows are still shown.`;
            setMarketStatus(message, true, true);
        } else {
            const message = error instanceof TypeError
                ? "Market output is unavailable because the Corevista API cannot be reached. Baseline rows are shown; start the backend and retry."
                : `Market output could not be loaded. Baseline rows are shown. ${error.message}`;
            setMarketStatus(message, true, true);
        }
        setStatus(`Showing baseline rows for ${state.marketDate}; market output is unavailable.`);
        return false;
    }
}

function marketMetricValues(rows) {
    const sum = (column) => {
        const values = rows.map((row) => numericValue(row?.[column])).filter((value) => value !== null);
        return values.length ? values.reduce((total, value) => total + value, 0) : null;
    };
    const quantity = sum("Quantity_Sold_Tonnes");
    const weightedAverage = (column) => {
        let weight = 0;
        const weighted = rows.reduce((total, row) => {
            const value = numericValue(row?.[column]);
            const rowQuantity = numericValue(row?.Quantity_Sold_Tonnes);
            if (value === null || rowQuantity === null) return total;
            weight += rowQuantity;
            return total + value * rowQuantity;
        }, 0);
        return weight ? weighted / weight : null;
    };
    let validCostRows = 0;
    const totalCosts = rows.reduce((total, row) => {
        const rowQuantity = numericValue(row?.Quantity_Sold_Tonnes);
        const manufacturing = numericValue(row?.Manufacturing_Cost_Per_Tonne_INR);
        const transport = numericValue(row?.Transport_Cost_Per_Tonne_INR);
        const storage = numericValue(row?.Storage_Cost_Per_Tonne_INR);
        if (rowQuantity === null || manufacturing === null || transport === null || storage === null) return total;
        validCostRows++;
        return total + (manufacturing + transport + storage) * rowQuantity;
    }, 0);
    return {
        revenue: sum("Total_Sales_Revenue_INR"),
        ebitda: weightedAverage("EBITDA_Per_Tonne_INR"),
        quantity,
        stock: sum("Closing_Stock_Tonnes"),
        price: weightedAverage("Selling_Price_Per_Bag_INR"),
        costs: validCostRows ? totalCosts : null
    };
}

function marketDeltaText(current, comparison, label) {
    if (current === null || comparison === null || comparison === undefined || comparison === 0) {
        return `— vs ${label}`;
    }
    const delta = ((current - comparison) / Math.abs(comparison)) * 100;
    const arrow = delta > 0.005 ? "▲" : delta < -0.005 ? "▼" : "•";
    return `${arrow} ${delta > 0 ? "+" : ""}${delta.toFixed(2)}% vs ${label}`;
}

function formatMarketValue(metric, value) {
    if (value === null || !Number.isFinite(value)) return "—";
    const digits = ["quantity", "stock"].includes(metric) ? 2 : 2;
    const formatted = value.toLocaleString("en-IN", { maximumFractionDigits: digits });
    if (metric === "quantity" || metric === "stock") return `${formatted} t`;
    if (metric === "ebitda") return `₹${formatted} / t`;
    if (metric === "price") return `₹${formatted} / bag`;
    return `₹${formatted}`;
}

function renderMarketKpis() {
    const current = marketMetricValues(state.rawRows);
    const baseline = marketMetricValues(state.marketBaselineRows);
    const previous = marketMetricValues(state.previousMarketRows);
    const metrics = [
        ["revenue", "Total Revenue"],
        ["ebitda", "Weighted EBITDA / Tonne"],
        ["quantity", "Quantity Sold"],
        ["stock", "Closing Stock"],
        ["price", "Average Selling Price"],
        ["costs", "Mfg + Logistics Cost"]
    ];
    document.querySelectorAll("[data-market-kpis]").forEach((container) => {
        container.replaceChildren();
        metrics.forEach(([key, label]) => {
            const card = document.createElement("article");
            card.className = "market-kpi-card";
            const heading = document.createElement("span");
            heading.className = "market-kpi-label";
            heading.textContent = label;
            const value = document.createElement("strong");
            value.className = "market-kpi-value";
            value.textContent = formatMarketValue(key, state.rawRows.length ? current[key] : null);
            const baselineDelta = document.createElement("span");
            baselineDelta.className = "market-delta";
            baselineDelta.textContent = marketDeltaText(current[key], baseline[key], "baseline");
            baselineDelta.classList.toggle("positive", current[key] !== null && baseline[key] !== null && current[key] > baseline[key]);
            baselineDelta.classList.toggle("negative", current[key] !== null && baseline[key] !== null && current[key] < baseline[key]);
            const dayDelta = document.createElement("span");
            dayDelta.className = "market-delta";
            dayDelta.textContent = marketDeltaText(current[key], previous[key], "previous day");
            dayDelta.classList.toggle("positive", current[key] !== null && previous[key] !== null && current[key] > previous[key]);
            dayDelta.classList.toggle("negative", current[key] !== null && previous[key] !== null && current[key] < previous[key]);
            card.append(heading, value, baselineDelta, dayDelta);
            container.append(card);
        });
    });
}

async function saveMarketSnapshot() {
    const datasetId = el("datasetId").value;
    if (!state.token || !datasetId || !["ADMIN", "ANALYST"].includes(state.role)) {
        setMarketStatus("Log in and select a dataset before saving a market snapshot.", true);
        return;
    }
    const buttons = Array.from(document.querySelectorAll(".market-save-button"));
    buttons.forEach((button) => {
        button.disabled = true;
        button.textContent = "Saving…";
    });
    const title = `Market snapshot · ${state.marketDate} · ${state.marketMode}`;
    const marketSnapshot = {
        date: state.marketDate,
        mode: state.marketMode,
        factors: { ...state.marketFactors }
    };
    const config = {
        marketSnapshot,
        searchTerm: el("searchInput").value.trim(),
        searchColumn: el("columnFilter").value || "__ALL__",
        visibleRowCount: state.filteredRows.length
    };
    const reportPayload = {
        dataset_id: Number(datasetId),
        title,
        filters_json: JSON.stringify(config)
    };
    const token = state.token;
    let factorSaveError = "";
    try {
        if (state.marketMode === "custom") {
            try {
                const factorResponse = await fetch(`${API_BASE}/api/market-factors`, {
                    method: "POST",
                    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                    body: JSON.stringify({
                        ...marketRequestBody(state.marketDate),
                        notes: "Saved from Corevista market controls"
                    })
                });
                if (!factorResponse.ok) {
                    factorSaveError = `Daily factor persistence failed (HTTP ${factorResponse.status}): ${await responseError(factorResponse)}`;
                }
            } catch (error) {
                factorSaveError = error instanceof TypeError
                    ? "Daily factor persistence could not reach the backend."
                    : `Daily factor persistence failed: ${error.message}`;
            }
        }

        let report;
        if (state.reportsStorageMode === "local") {
            report = createLocalReport(reportPayload);
        } else {
            try {
                const response = await fetch(`${API_BASE}/api/reports`, {
                    method: "POST",
                    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                    body: JSON.stringify(reportPayload)
                });
                if (!response.ok) {
                    if ([404, 405].includes(response.status) || response.status >= 500) {
                        useLocalReports(`The custom reports API is unavailable (HTTP ${response.status}).`);
                        report = createLocalReport(reportPayload);
                    } else {
                        const message = await responseError(response);
                        if (response.status === 401) {
                            logoutUser("Your session expired. Sign in again to continue.");
                            return;
                        }
                        if (response.status === 403) {
                            state.authValid = true;
                            updateAuthUI();
                        }
                        throw new Error(`Could not save market report (HTTP ${response.status}): ${message}`);
                    }
                } else {
                    report = await response.json();
                }
            } catch (error) {
                if (!(error instanceof TypeError)) throw error;
                useLocalReports("The reports API could not be reached.");
                report = createLocalReport(reportPayload);
            }
        }
        if (state.token !== token) return;
        state.reports.unshift(report);
        renderReportsList();
        const reportStatus = state.reportsStorageMode === "local" ? "Saved report locally." : "Saved report to Corevista.";
        setMarketStatus(factorSaveError
            ? `${reportStatus} ${factorSaveError}`
            : `${reportStatus} Snapshot “${title}” is ready in Custom Reports.`);
    } catch (error) {
        setMarketStatus(error.message, true);
    } finally {
        buttons.forEach((button) => {
            button.textContent = "Save Market Snapshot";
            button.disabled = !state.token || !["ADMIN", "ANALYST"].includes(state.role) || !el("datasetId").value;
        });
    }
}

function marketCsvField(row, name) {
    const key = Object.keys(row || {}).find((column) => column.toLowerCase() === name.toLowerCase());
    return key ? row[key] : "";
}

function downloadMarketRateSample(event) {
    event.preventDefault();
    const date = state.marketDate || latestMarketDate(state.baselineRows) || new Date().toISOString().slice(0, 10);
    const pairs = new Map();
    state.baselineRows.forEach((row) => {
        const city = String(marketCsvField(row, "Destination_City") || "").trim();
        const grade = String(marketCsvField(row, "Cement_Grade") || "").trim();
        const price = numericValue(marketCsvField(row, "Selling_Price_Per_Bag_INR"));
        if (!city || !grade || price === null) return;
        const key = `${city.toLowerCase()}\u0000${grade.toLowerCase()}`;
        if (!pairs.has(key)) pairs.set(key, { city, grade, total: 0, count: 0 });
        const pair = pairs.get(key);
        pair.total += price;
        pair.count++;
    });

    const rows = pairs.size
        ? Array.from(pairs.values()).map((pair) => [
            date,
            pair.city,
            pair.grade,
            ((pair.total / pair.count) + 1).toFixed(2),
            "90.00"
        ])
        : [[date, "Madurai", "OPC 43", "385.27", "90.00"]];
    const escapeCsv = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
    const contents = [
        ["Date", "Destination_City", "Cement_Grade", "Actual_Bag_Price_INR", "Diesel_Rate_INR"].map(escapeCsv).join(","),
        ...rows.map((row) => row.map(escapeCsv).join(","))
    ].join("\r\n");
    downloadFile(`\uFEFF${contents}`, "text/csv;charset=utf-8;", "daily_market_rates.csv");
    setMarketStatus(`Downloaded a sample CSV with ${rows.length} city/grade rate rows for ${date}.`);
}

async function resetMarketRates() {
    if (state.role !== "ADMIN") {
        setMarketStatus("Only administrators can reset saved market rates.", true);
        return;
    }
    if (!window.confirm("Reset saved market rates for all users? This cannot be undone.")) return;
    try {
        const response = await fetch(`${API_BASE}/api/market-factors/reset`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${state.token}` }
        });
        if (!response.ok) throw new Error(`Could not reset market rates (HTTP ${response.status}): ${await responseError(response)}`);
        const result = await response.json();
        setMarketStatus(`Reset saved market rates. Removed ${Number(result.removedCount) || 0} rate record(s).`);
    } catch (error) {
        setMarketStatus(error.message, true);
    }
}

async function importMarketRates() {
    const input = el("marketRatesFile");
    const file = input.files[0];
    const datasetId = el("datasetId").value;
    if (!file) return;
    if (!["ADMIN", "ANALYST"].includes(state.role)) {
        setMarketStatus("Your role does not allow market-rate imports.", true);
        input.value = "";
        return;
    }
    if (!state.token || !datasetId) {
        setMarketStatus("Log in and select a dataset before importing market rates.", true);
        input.value = "";
        return;
    }
    if (!/\.csv$/i.test(file.name)) {
        setMarketStatus("Choose a .csv market rate file.", true);
        input.value = "";
        return;
    }

    const buttons = Array.from(document.querySelectorAll("[data-import-market-rates]"));
    buttons.forEach((button) => {
        button.disabled = true;
        button.textContent = "Importing…";
    });
    setMarketStatus(`Importing ${file.name}…`);
    const token = state.token;
    try {
        const formData = new FormData();
        formData.append("file", file);
        formData.append("datasetId", datasetId);
        const response = await fetch(`${API_BASE}/api/market-factors/import`, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
            body: formData
        });
        if (!response.ok) {
            const detail = await responseError(response);
            if (response.status === 401) {
                logoutUser("Your session expired. Sign in again before importing market rates.");
                return;
            }
            if (response.status === 403) {
                state.authValid = true;
                updateAuthUI();
            }
            throw new Error(response.status === 403
                    ? `Access denied: ${detail}`
                    : `Market rate import failed (HTTP ${response.status}): ${detail}`);
        }
        const result = await response.json();
        const importedDates = Array.isArray(result.importedDates)
            ? result.importedDates.map(String).filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value)).sort()
            : [];
        if (!importedDates.length) {
            throw new Error("The import response did not contain any imported dates.");
        }
        const latestDate = importedDates[importedDates.length - 1];
        state.marketDate = latestDate;
        state.marketMode = "feed";
        const refreshed = await applyMarketMode();
        const cityGradeCount = Number(result.cityGradeOverrideCount ?? result.updatedSegmentCount ?? 0);
        const otherCount = Math.max(0, Number(result.updatedSegmentCount ?? cityGradeCount) - cityGradeCount);
        const warnings = Array.isArray(result.warnings) ? result.warnings : [];
        const summary = `Imported ${importedDates.length} dates and ${cityGradeCount} city/grade overrides${otherCount ? ` plus ${otherCount} other segment overrides` : ""}.`;
        if (refreshed) {
            const message = `${summary} Active date: ${latestDate}.${warnings.length ? ` ${warnings.length} warning(s); see import details.` : ""}`;
            setMarketStatus(message);
            setStatus(message);
        } else {
            const detail = document.querySelector("[data-market-status]")?.textContent || "market rows could not be refreshed";
            setMarketStatus(`${summary} Import succeeded, but the latest market view could not refresh: ${detail}`, true);
        }
    } catch (error) {
        const message = error instanceof TypeError
            ? "Could not connect to Corevista. Check that the backend is running on port 8000."
            : error.message;
        setMarketStatus(message, true);
        setStatus(message, true);
    } finally {
        input.value = "";
        buttons.forEach((button) => {
            button.textContent = "Import Market Rates (.csv)";
            button.disabled = !state.token || !el("datasetId").value;
        });
    }
}

async function refreshDatasets(loadRows = true, preferredId = "") {
    if (!state.token) {
        setStatus("Sign in to load protected datasets. Warehouse and driver tools are available locally.");
        clearDashboard("Workspace ready. Sign in only to access protected datasets.");
        return false;
    }

    try {
        const res = await fetch(`${API_BASE}/api/datasets`, {
            cache: "no-store",
            headers: { Authorization: `Bearer ${state.token}` }
        });
        if (res.status === 401) {
            logoutUser("Your session expired. Sign in again to continue.");
            return false;
        }
        if (!res.ok) {
            throw new Error(`Could not load datasets (HTTP ${res.status}): ${await responseError(res)}`);
        }

        const payload = await res.json();
        state.datasets = Array.isArray(payload) ? payload : [];
        const previousId = el("datasetId").value;
        const preferredDataset = state.datasets.find((dataset) =>
            String(dataset.id) === String(preferredId || previousId)
        );
        const latestWithRows = state.datasets.find((dataset) => Number(dataset.rowCount) > 0);
        const selectedId = String(
            (preferredDataset && Number(preferredDataset.rowCount) > 0 ? preferredDataset.id : null)
            || latestWithRows?.id
            || state.datasets[0]?.id
            || ""
        );
        renderDatasetOptions(selectedId);
        renderDatasetHistory();
        renderReportDatasetOptions(selectedId);
        updateAuthUI();

        if (!state.datasets.length) {
            clearDashboard("No datasets yet. Upload a CSV or XLSX file to get started.");
            setStatus("No datasets found. Upload a CSV or XLSX file to get started.");
            return true;
        }

        if (loadRows) {
            await fetchDatasetRows();
        }
        return true;
    } catch (error) {
        setStatus(error.message, true);
        setDatasetSwitchMessage(error.message, true);
        return false;
    }
}

async function deleteDataset(dataset) {
    if (state.role !== "ADMIN") return;
    if (!window.confirm(`Delete "${dataset.name || `Dataset ${dataset.id}`}"? This cannot be undone.`)) return;
    try {
        const response = await fetch(`${API_BASE}/api/datasets/${encodeURIComponent(dataset.id)}`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${state.token}` }
        });
        if (response.status === 401) {
            logoutUser("Your session expired. Sign in again before deleting datasets.");
            return;
        }
        if (!response.ok) {
            throw new Error(`Could not delete dataset (HTTP ${response.status}): ${await responseError(response)}`);
        }
        await refreshDatasets();
        setDatasetSwitchMessage(`Deleted "${dataset.name || `Dataset ${dataset.id}`}".`);
    } catch (error) {
        setDatasetSwitchMessage(error.message, true);
    }
}

function renderDatasetOptions(selectedId) {
    const select = el("datasetId");
    select.replaceChildren();
    if (!state.datasets.length) {
        const option = document.createElement("option");
        option.value = "";
        option.textContent = state.token ? "No datasets available" : "Login to list datasets";
        select.append(option);
        renderHistoryOptions();
        renderReportDatasetOptions("");
        updateDatasetSummary();
        return;
    }

    state.datasets.forEach((dataset) => {
        const option = document.createElement("option");
        option.value = String(dataset.id);
        const sampleLabel = dataset.builtIn ? " (Included sample data)" : "";
        option.textContent = `${dataset.name || `Dataset ${dataset.id}`}${sampleLabel} (#${dataset.id})`;
        select.append(option);
    });
    const requestedDataset = state.datasets.find((dataset) => String(dataset.id) === selectedId);
    const latestWithRows = state.datasets.find((dataset) => Number(dataset.rowCount) > 0);
    const defaultDataset = latestWithRows || state.datasets[0];
    select.value = requestedDataset && Number(requestedDataset.rowCount) > 0
        ? String(requestedDataset.id)
        : String(defaultDataset.id);
    renderHistoryOptions();
    renderReportDatasetOptions(select.value);
    updateDatasetSummary();
}

function renderReportDatasetOptions(selectedId = "") {
    const select = el("reportDatasetSelect");
    const currentValue = selectedId || select.value || el("datasetId").value;
    select.replaceChildren();
    if (!state.datasets.length) {
        const option = document.createElement("option");
        option.value = "";
        option.textContent = "No datasets available";
        select.append(option);
        select.disabled = true;
        return;
    }

    state.datasets.forEach((dataset) => {
        const option = document.createElement("option");
        option.value = String(dataset.id);
        option.textContent = `${dataset.name || `Dataset ${dataset.id}`} (#${dataset.id})`;
        select.append(option);
    });
    select.value = state.datasets.some((dataset) => String(dataset.id) === currentValue)
        ? currentValue
        : String(state.datasets[0].id);
    select.disabled = !state.token;
}

function renderReportColumnOptions() {
    populateSelect("reportColumnSelect", ["__ALL__", ...state.columns], (column) =>
        column === "__ALL__" ? "All columns" : column
    );
}

function renderHistoryOptions() {
    const select = el("historyDatasetSelect");
    select.replaceChildren();
    if (!state.datasets.length) {
        const option = document.createElement("option");
        option.value = "";
        option.textContent = "No datasets loaded";
        select.append(option);
        select.disabled = true;
        return;
    }

    state.datasets.forEach((dataset) => {
        const option = document.createElement("option");
        option.value = String(dataset.id);
        option.textContent = `${dataset.name || `Dataset ${dataset.id}`} (#${dataset.id})`;
        select.append(option);
    });
    select.disabled = !state.token;
}

function renderDatasetHistory() {
    const container = el("datasetHistory");
    container.replaceChildren();
    el("datasetHistoryCount").textContent = String(state.datasets.length);
    if (!state.datasets.length) {
        const empty = document.createElement("div");
        empty.className = "history-empty";
        empty.textContent = "Your datasets will appear here after upload.";
        container.append(empty);
        return;
    }

    state.datasets.forEach((dataset) => {
        const item = document.createElement("article");
        item.className = "history-item";
        const details = document.createElement("div");
        details.className = "history-item-details";
        const name = document.createElement("strong");
        name.textContent = dataset.name || `Dataset ${dataset.id}`;
        const meta = document.createElement("span");
        const uploadedAt = dataset.uploadedAt
            ? new Date(dataset.uploadedAt).toLocaleDateString()
            : (dataset.builtIn ? "Included sample data" : "Saved dataset");
        meta.textContent = `ID #${dataset.id} · ${uploadedAt}`;
        details.append(name, meta);

        const actions = document.createElement("div");
        actions.className = "history-item-actions";
        const loadButton = document.createElement("button");
        loadButton.type = "button";
        loadButton.className = "history-load-button";
        loadButton.textContent = "Load";
        loadButton.disabled = !state.token;
        loadButton.addEventListener("click", () => loadDatasetById(dataset.id, "explorer"));
        actions.append(loadButton);
        if (state.role === "ADMIN") {
            const deleteButton = document.createElement("button");
            deleteButton.type = "button";
            deleteButton.className = "history-delete-button";
            deleteButton.textContent = "Delete";
            deleteButton.addEventListener("click", () => void deleteDataset(dataset));
            actions.append(deleteButton);
        }
        item.append(details, actions);
        container.append(item);
    });
}

function updateDatasetSummary(datasetName = "") {
    const id = el("datasetId").value;
    const dataset = state.datasets.find((item) => String(item.id) === id);
    if (datasetName) state.activeDatasetName = datasetName;
    else if (dataset?.name) state.activeDatasetName = dataset.name;
    else if (id && !state.activeDatasetName) state.activeDatasetName = `Dataset ${id}`;
    else if (!id) state.activeDatasetName = "";

    el("activeDatasetName").textContent = state.activeDatasetName || "No dataset selected";
    el("activeDatasetId").textContent = id ? `#${id}` : "—";
    el("activeDatasetRows").textContent = state.baselineRows.length.toLocaleString();
    el("refreshBtn").disabled = !state.token || !id;
    el("syncTodayDataBtn").disabled = !state.token || !["ADMIN", "ANALYST"].includes(state.role) || !id;
    el("emptyDatasetPrompt").hidden = state.role === "VIEWER" || state.datasets.length > 0 || Boolean(id);
    el("datasetStateLabel").textContent = id ? "Active" : (state.datasets.length ? "Select dataset" : "No dataset");
    el("explorerDatasetId").textContent = id ? `· Dataset #${id}` : "";
    el("explorerDatasetInfo").textContent = id
        ? `${state.activeDatasetName || `Dataset ${id}`} · ${state.rawRows.length.toLocaleString()} rows · scenario date ${state.marketDate || "not set"}`
        : "Inspect and search every row in the active dataset.";
    el("explorerRefreshBtn").disabled = !state.token || !id;
    el("profileDatasetName").textContent = state.activeDatasetName || "No dataset selected";
    el("profileDatasetId").textContent = id ? `Dataset ID #${id}` : "Dataset ID —";
    el("profileDatasetRows").textContent = `${state.baselineRows.length.toLocaleString()} rows · ${state.columns.length.toLocaleString()} columns`;
}

async function fetchDatasetRows() {
    if (!state.token) {
        setStatus("Sign in to load protected dataset rows.");
        setDatasetSwitchMessage("Sign in to load a dataset. Local warehouse and driver tools remain available.");
        return false;
    }
    if (state.rowsLoading) {
        state.refreshPending = true;
        return false;
    }
    const id = el("datasetId").value;
    const datasetChanged = id !== state.activeDatasetId;
    if (!id) {
        clearDashboard("Select a dataset to view its rows.");
        return false;
    }
    const token = state.token;
    state.rowsLoading = true;
    try {
        const res = await fetch(`${API_BASE}/api/datasets/${encodeURIComponent(id)}/rows`, {
            cache: "no-store",
            headers: { Authorization: `Bearer ${state.token}` }
        });
        if (res.status === 401) {
            logoutUser("Your session expired. Sign in again to continue.");
            return false;
        }
        if (!res.ok) {
            const error = new Error(`Failed to fetch dataset ${id} (HTTP ${res.status}): ${await responseError(res)}`);
            error.status = res.status;
            throw error;
        }
        const payload = await res.json();
        const rows = Array.isArray(payload) ? payload : (payload.rows || []);
        if (state.token !== token || el("datasetId").value !== id) return;
        if (datasetChanged) resetDatasetFilters();
        state.activeDatasetId = id;
        state.baselineRows = rows;
        state.rawRows = rows;
        if (datasetChanged || !state.marketDate) {
            state.marketDate = latestMarketDate(rows) || new Date().toISOString().slice(0, 10);
        }
        if (!rows.length) state.emptyTableMessage = `Dataset #${id} has no rows.`;
        if (payload.dataset_name) state.activeDatasetName = payload.dataset_name;
        updateDatasetSummary(payload.dataset_name || "");
        analyzeSchema(rows);
        if (datasetChanged) {
            state.visibleColumns = [...state.columns];
            renderColumnPicker();
        }
        const marketLoaded = await applyMarketMode();
        if (marketLoaded) {
            setStatus(`Loaded ${rows.length} baseline rows from Dataset #${id} at ${new Date().toLocaleTimeString()}`);
        }
        updateOverallSummary();
        await refreshOverallAnomalyInsight(true);
        setDatasetSwitchMessage(`Loaded ${rows.length.toLocaleString()} rows from Dataset #${id}.`);
        return true;
    } catch (err) {
        if (state.token === token && el("datasetId").value === id) {
            if (datasetChanged || err.status === 403 || err.status === 404) {
                state.activeDatasetName = "";
                clearDashboard(`Dataset #${id} could not be loaded.`);
            }
            setStatus(err.message, true);
            setDatasetSwitchMessage(err.message, true);
            if (err.status === 403 || err.status === 404) {
                setMarketStatus(
                    `Dataset #${id} is not available to your account. Choose one of your accessible datasets.`,
                    true,
                    true
                );
            } else {
                setMarketStatus(`Could not load baseline rows. ${err.message}`, true, true);
            }
        }
        return false;
    } finally {
        state.rowsLoading = false;
        if (state.refreshPending) {
            state.refreshPending = false;
            if (state.token) void fetchDatasetRows();
        }
    }
}

async function syncTodaysData() {
    const button = el("syncTodayDataBtn");
    const datasetId = el("datasetId").value;
    if (!state.token || !datasetId) {
        setStatus("Sign in and select a dataset before syncing today's data.", true);
        return;
    }

    button.disabled = true;
    button.textContent = "Syncing Today's Data…";
    try {
        const response = await fetch(
            `${API_BASE}/api/datasets/${encodeURIComponent(datasetId)}/roll-forward`,
            {
                method: "POST",
                cache: "no-store",
                headers: { Authorization: `Bearer ${state.token}` }
            }
        );
        if (response.status === 401) {
            logoutUser("Your session expired. Sign in again to continue.");
            return;
        }
        if (!response.ok) {
            throw new Error(`Could not sync today's data (HTTP ${response.status}): ${await responseError(response)}`);
        }
        const result = await response.json();
        const rowsLoaded = await fetchDatasetRows();
        if (!rowsLoaded) throw new Error("Daily rows were saved, but the dataset could not be reloaded.");
        const appendedRows = Number(result.appendedRows) || 0;
        setStatus(appendedRows
            ? `Synced today's data: ${appendedRows.toLocaleString()} new rows added through ${result.latestDate}.`
            : result.latestDate
                ? `Dataset is already current through ${result.latestDate}.`
                : "This dataset has no dated rows to sync.");
    } catch (error) {
        setStatus(error.message, true);
    } finally {
        button.textContent = "Sync Today's Data";
        button.disabled = !state.token || !el("datasetId").value;
    }
}

function setDatasetSwitchMessage(message, isError = false) {
    const status = el("datasetSwitchMessage");
    status.textContent = message;
    status.classList.toggle("error", isError);
}

function clearDashboard(message) {
    state.rawRows = [];
    state.baselineRows = [];
    state.activeDatasetId = "";
    state.activeDatasetName = "";
    state.filteredRows = [];
    state.marketBaselineRows = [];
    state.previousMarketRows = [];
    state.columns = [];
    state.visibleColumns = [];
    state.numericCols = [];
    state.categoryCols = [];
    state.sortCol = null;
    state.emptyTableMessage = message;
    populateSelect("columnFilter", ["__ALL__"], () => "All Columns");
    updateSearchPlaceholder();
    renderColumnPicker();
    populateSelect("catColSelect", []);
    populateSelect("numColSelect", []);
    el("searchInput").value = "";
    el("rowCounter").textContent = "0 rows";
    el("kpiRows").textContent = "0";
    el("kpiTotalSub").textContent = "of 0 total rows";
    el("kpiCols").textContent = "0";
    el("kpiNumLabel").textContent = "Numeric Metric Total";
    el("kpiNumSum").textContent = "—";
    el("kpiNumAvg").textContent = "Avg: —";
    el("kpiCatLabel").textContent = "Distinct Categories";
    el("kpiCatCount").textContent = "—";
    el("kpiTopCat").textContent = "Top: —";
    el("rowsRing").style.setProperty("--progress", "0%");
    el("numericProgress").style.width = "0%";
    el("columnProgress").style.width = "0%";
    el("categoryProgress").style.width = "0%";
    el("numericSummaryCards").replaceChildren();
    el("numericSummaryCards").hidden = true;
    el("exportCsvBtn").disabled = true;
    state.currentPage = 1;
    el("tableContainer").innerHTML = `<div class="empty-state">${escapeHtml(message)}</div>`;
    renderTable();
    updateDatasetSummary();
    renderCharts();
    renderMarketKpis();
}

function resetDatasetFilters() {
    el("searchInput").value = "";
    el("columnFilter").value = "__ALL__";
    el("columnPicker").open = false;
    state.sortCol = null;
    state.sortAsc = true;
    state.visibleColumns = [];
    state.currentPage = 1;
    updateSearchPlaceholder();
}

function clearExplorerFilters() {
    resetDatasetFilters();
    state.visibleColumns = [...state.columns];
    renderColumnPicker();
    applyFilterAndSort();
    setStatus("Filters cleared. Showing all dataset rows.");
}

async function uploadDataset() {
    if (!state.token) {
        setUploadFeedback("Your session is unavailable. Log in again before uploading.", true);
        return;
    }

    const file = el("datasetFile").files[0];
    if (!file) {
        setUploadFeedback("Choose a CSV or XLSX file to upload.", true);
        el("datasetFile").focus();
        return;
    }
    if (!/\.(csv|xlsx)$/i.test(file.name)) {
        setUploadFeedback("Unsupported file type. Choose a .csv or .xlsx file.", true);
        return;
    }
    if (file.size > 10 * 1024 * 1024) {
        setUploadFeedback("This file exceeds the 10 MB upload limit. Choose a smaller file.", true);
        return;
    }

    const formData = new FormData();
    formData.append("file", file);
    const name = el("datasetName").value.trim();
    if (name) formData.append("name", name);

    const uploadButton = el("uploadBtn");
    uploadButton.disabled = true;
    uploadButton.textContent = "Uploading...";
    el("uploadResult").hidden = true;
    setUploadFeedback(`Uploading ${file.name}...`);
    try {
        const res = await fetch(`${API_BASE}/api/datasets/upload`, {
            method: "POST",
            headers: { Authorization: `Bearer ${state.token}` },
            body: formData
        });
        if (!res.ok) {
            const detail = await responseError(res);
            throw new Error(uploadFailureMessage(res.status, detail));
        }

        const result = await res.json();
        const datasetId = result.datasetId ?? result.id;
        if (datasetId === undefined || datasetId === null) {
            throw new Error("Upload succeeded, but the response did not include a dataset ID.");
        }

        state.lastUpload = {
            datasetId: String(datasetId),
            fileName: file.name,
            rowCount: Number(result.rowCount ?? result.row_count ?? 0),
            status: "Created"
        };
        const listed = await refreshDatasets(false, datasetId);
        let rowsLoaded = false;
        if (listed) rowsLoaded = await fetchDatasetRows();
        state.lastUpload.rowCount = Number(result.rowCount ?? result.row_count ?? (rowsLoaded ? state.rawRows.length : 0));
        state.lastUpload.status = rowsLoaded ? "Uploaded and ready" : "Uploaded";
        el("uploadResultId").textContent = `#${state.lastUpload.datasetId}`;
        el("uploadResultFile").textContent = state.lastUpload.fileName;
        el("uploadResultRows").textContent = state.lastUpload.rowCount.toLocaleString();
        el("uploadResultStatus").textContent = state.lastUpload.status;
        el("uploadResult").hidden = false;
        setUploadFeedback(`Upload complete. Dataset #${datasetId} is ready.`, false, true);
        el("datasetFile").value = "";
        el("datasetName").value = "";
        el("selectedFileName").textContent = "No file selected";
    } catch (error) {
        const message = error instanceof TypeError
            ? "Could not connect to Corevista. Check that the server is running and try again."
            : error.message;
        setUploadFeedback(message, true);
    } finally {
        uploadButton.textContent = "Upload Dataset";
        updateAuthUI();
    }
}

function uploadFailureMessage(status, detail) {
    if (status === 401) return "Upload unauthorized (401). Your token may have expired; log out and sign in again.";
    if (status === 403) return "Upload forbidden (403). Your account does not have permission to upload this dataset.";
    if (status === 413) return "Upload rejected (413). The file exceeds the server's 10 MB size limit.";
    if (status === 400 || status === 415) {
        return `Upload rejected (${status}). Check that the spreadsheet is valid CSV or XLSX${detail ? `: ${detail}` : "."}`;
    }
    return `Upload failed (HTTP ${status}): ${detail || "The server could not process this file."}`;
}

function setUploadFeedback(message, isError = false, isSuccess = false) {
    const feedback = el("uploadFeedback");
    feedback.textContent = message;
    feedback.classList.toggle("error", isError);
    feedback.classList.toggle("success", isSuccess);
}

async function loadDatasetById(datasetId, destination = "") {
    const id = String(datasetId ?? "").trim();
    if (!/^[1-9]\d*$/.test(id)) {
        setDatasetSwitchMessage("Enter a valid positive Dataset ID.", true);
        return false;
    }
    if (!state.token) {
        setDatasetSwitchMessage("Your session is unavailable. Log in again to load a dataset.", true);
        return false;
    }

    const select = el("datasetId");
    let option = Array.from(select.options).find((item) => item.value === id);
    if (!option) {
        option = document.createElement("option");
        option.value = id;
        option.textContent = `Dataset ${id} (manual ID)`;
        select.append(option);
    }
    select.disabled = false;
    select.value = id;
    el("historyDatasetSelect").value = id;
    el("datasetIdInput").value = id;
    state.activeDatasetName = "";
    updateDatasetSummary();
    setDatasetSwitchMessage(`Loading Dataset #${id}...`);

    const loaded = await fetchDatasetRows();
    if (!loaded) return false;
    if (destination === "explorer") navigateToExplorer();
    else if (destination === "dashboard") navigateToDashboard("dashboardHome");
    return true;
}

function navigateToDatasets() {
    el("dashboardView").hidden = true;
    el("explorerView").hidden = true;
    el("warehouseDriversView").hidden = true;
    el("profileView").hidden = true;
    el("purchaseBillsView").hidden = true;
    el("reportsView").hidden = true;
    el("datasetsView").hidden = false;
    el("breadcrumbCurrent").textContent = "Datasets";
    el("topbarHeading").textContent = "Datasets & Upload";
    setActiveNavigation("datasets");
    history.replaceState(null, "", "#datasetsView");
    window.scrollTo({ top: 0 });
}

function navigateToDashboard(anchorId = "dashboardHome") {
    if (anchorId === "recordsSection") {
        navigateToExplorer();
        return;
    }
    el("datasetsView").hidden = true;
    el("explorerView").hidden = true;
    el("warehouseDriversView").hidden = true;
    el("profileView").hidden = true;
    el("purchaseBillsView").hidden = true;
    el("reportsView").hidden = true;
    el("dashboardView").hidden = false;
    const isAnalytics = anchorId === "analyticsSection";
    const isTableau = anchorId === "tableauSection";
    const isSummary = anchorId === "overallSummarySection";
    const isMarketStudio = anchorId === "marketStudioSection";
    const title = isMarketStudio ? "Market Studio" : isAnalytics ? "Analytics" : isTableau ? "Tableau Analytics" : isSummary ? "Overall Summary" : "Dashboard";
    el("breadcrumbCurrent").textContent = title;
    el("topbarHeading").textContent = title;
    setActiveNavigation(isMarketStudio ? "market-studio" : isAnalytics ? "analytics" : isTableau ? "tableau" : isSummary ? "overall-summary" : "dashboard");
    history.replaceState(null, "", `#${anchorId}`);
    if (anchorId === "dashboardHome") window.scrollTo({ top: 0 });
    else el(anchorId).scrollIntoView({ behavior: "smooth", block: "start" });
}

function navigateToExplorer() {
    el("dashboardView").hidden = true;
    el("datasetsView").hidden = true;
    el("warehouseDriversView").hidden = true;
    el("profileView").hidden = true;
    el("purchaseBillsView").hidden = true;
    el("reportsView").hidden = true;
    el("explorerView").hidden = false;
    el("breadcrumbCurrent").textContent = "Data Explorer";
    el("topbarHeading").textContent = "Data Explorer";
    setActiveNavigation("explorer");
    history.replaceState(null, "", "#explorerView");
    window.scrollTo({ top: 0 });
}

function navigateToWarehouseDrivers() {
    if (state.role === "ANALYST") {
        navigateToDashboard("overallSummarySection");
        return;
    }
    el("dashboardView").hidden = true;
    el("datasetsView").hidden = true;
    el("explorerView").hidden = true;
    el("profileView").hidden = true;
    el("reportsView").hidden = true;
    el("warehouseDriversView").hidden = false;
    el("purchaseBillsView").hidden = true;
    el("breadcrumbCurrent").textContent = "Warehouse & Drivers";
    el("topbarHeading").textContent = "Warehouse & Driver Details";
    setActiveNavigation("warehouse-drivers");
    history.replaceState(null, "", "#warehouseDriversView");
    window.scrollTo({ top: 0 });
}

function setActiveNavigation(view) {
    document.querySelectorAll(".sidebar-link").forEach((link) => {
        const active = link.dataset.view === view;
        link.classList.toggle("active", active);
        if (active) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
    });
}

function navigateToProfile() {
    el("dashboardView").hidden = true;
    el("explorerView").hidden = true;
    el("datasetsView").hidden = true;
    el("warehouseDriversView").hidden = true;
    el("purchaseBillsView").hidden = true;
    el("reportsView").hidden = true;
    el("profileView").hidden = false;
    el("breadcrumbCurrent").textContent = "Profile";
    el("topbarHeading").textContent = "Profile";
    setActiveNavigation("profile");
    history.replaceState(null, "", "#profileView");
    window.scrollTo({ top: 0 });
    void loadProfileDetails();
}

function navigateToReports() {
    el("dashboardView").hidden = true;
    el("explorerView").hidden = true;
    el("datasetsView").hidden = true;
    el("warehouseDriversView").hidden = true;
    el("profileView").hidden = true;
    el("purchaseBillsView").hidden = true;
    el("reportsView").hidden = false;
    el("breadcrumbCurrent").textContent = "Reports";
    el("topbarHeading").textContent = "Reports";
    setActiveNavigation("reports");
    renderReportDatasetOptions(el("datasetId").value);
    renderReportColumnOptions();
    el("reportSearchInput").value = el("searchInput").value;
    el("reportColumnSelect").value = el("columnFilter").value || "__ALL__";
    history.replaceState(null, "", "#reportsView");
    window.scrollTo({ top: 0 });
    void loadReports();
}

function setPurchaseBillsStatus(message, isError = false) {
    const status = el("purchaseBillsStatus");
    status.textContent = message;
    status.classList.toggle("error", isError);
}

function setPurchaseBillUploadStatus(message, isError = false) {
    const status = el("purchaseBillUploadStatus");
    status.textContent = message;
    status.classList.toggle("error", isError);
}

async function loadPurchaseBillViewers() {
    if (!state.token || state.role !== "ADMIN") return;
    const requestId = ++state.purchaseBillViewersRequestId;
    const token = state.token;
    const select = el("recipientViewerSelect");
    select.replaceChildren(new Option("Loading viewers…", ""));
    setPurchaseBillUploadStatus("");
    try {
        const response = await fetch(`${API_BASE}/api/bills/viewers`, {
            cache: "no-store",
            headers: { Authorization: `Bearer ${token}` }
        });
        if (requestId !== state.purchaseBillViewersRequestId || state.token !== token) return;
        if (!response.ok) {
            throw new Error(`Could not load viewers (HTTP ${response.status}): ${await responseError(response)}`);
        }
        const viewers = await response.json();
        if (!Array.isArray(viewers)) {
            throw new Error("The viewers API returned an unexpected response.");
        }
        state.purchaseBillViewers = viewers;
        select.replaceChildren(new Option("Select a recipient viewer", ""));
        viewers.forEach((viewer) => {
            const option = new Option(
                viewer.email ? `${viewer.displayName || viewer.username} · ${viewer.email}` : viewer.displayName || viewer.username,
                String(viewer.id)
            );
            select.add(option);
        });
        el("uploadPurchaseBillBtn").disabled = viewers.length === 0;
        if (!viewers.length) setPurchaseBillUploadStatus("No active viewer accounts are available.");
    } catch (error) {
        if (requestId !== state.purchaseBillViewersRequestId || state.token !== token) return;
        state.purchaseBillViewers = [];
        select.replaceChildren(new Option("Viewer list unavailable", ""));
        el("uploadPurchaseBillBtn").disabled = true;
        setPurchaseBillUploadStatus(error.message, true);
    }
}

function renderPurchaseBills() {
    const rows = el("purchaseBillsRows");
    rows.replaceChildren();
    if (!state.purchaseBills.length) {
        const emptyRow = document.createElement("tr");
        const emptyCell = document.createElement("td");
        emptyCell.className = "bill-empty-cell";
        emptyCell.colSpan = 7;
        emptyCell.textContent = "No purchase bills match this search.";
        emptyRow.append(emptyCell);
        rows.append(emptyRow);
        return;
    }

    state.purchaseBills.forEach((bill) => {
        const row = document.createElement("tr");
        const date = bill.billDate ? new Date(`${bill.billDate}T00:00:00`) : null;
        const dateText = date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString() : "—";
        const amount = bill.amount == null || !Number.isFinite(Number(bill.amount))
            ? "—"
            : Number(bill.amount).toLocaleString(undefined, { maximumFractionDigits: 2 });
        [
            bill.billNumber || "—",
            bill.purchaseRef || "—",
            bill.vendorName || "—",
            dateText,
            amount,
            bill.recipientEmail || "—"
        ].forEach((value) => {
            const cell = document.createElement("td");
            cell.textContent = String(value);
            row.append(cell);
        });
        const actionCell = document.createElement("td");
        const actions = document.createElement("div");
        actions.className = "purchase-bill-actions";
        [
            { action: "view", text: "View Bill", className: "secondary" },
            { action: "download", text: "Download", className: "secondary" },
            ...(state.role === "ADMIN"
                ? [{ action: "delete", text: "Delete", className: "secondary delete-bill-button" }]
                : [])
        ].forEach(({ action, text, className }) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = className;
            button.dataset.billAction = action;
            button.dataset.billId = String(bill.id);
            button.textContent = text;
            actions.append(button);
        });
        actionCell.append(actions);
        row.append(actionCell);
        rows.append(row);
    });
}

async function loadPurchaseBills(search = "") {
    if (!state.token) {
        setPurchaseBillsStatus("Sign in to view purchase bills.", true);
        return;
    }
    const token = state.token;
    const requestId = ++state.purchaseBillsRequestId;
    setPurchaseBillsStatus("Loading purchase bills…");
    const params = new URLSearchParams();
    if (search.trim()) params.set("search", search.trim());
    const query = params.toString();
    try {
        const response = await fetch(`${API_BASE}/api/bills${query ? `?${query}` : ""}`, {
            cache: "no-store",
            headers: { Authorization: `Bearer ${token}` }
        });
        if (requestId !== state.purchaseBillsRequestId || state.token !== token) return;
        if (!response.ok) {
            throw new Error(`Could not load purchase bills (HTTP ${response.status}): ${await responseError(response)}`);
        }
        const bills = await response.json();
        if (!Array.isArray(bills)) {
            throw new Error("The purchase bills API returned an unexpected response.");
        }
        state.purchaseBills = bills;
        renderPurchaseBills();
        setPurchaseBillsStatus(`${bills.length.toLocaleString()} purchase bill${bills.length === 1 ? "" : "s"} found.`);
    } catch (error) {
        if (requestId !== state.purchaseBillsRequestId || state.token !== token) return;
        state.purchaseBills = [];
        renderPurchaseBills();
        setPurchaseBillsStatus(`Could not load purchase bills: ${error.message}`, true);
    }
}

function clearPurchaseBillPreview() {
    el("purchaseBillPdfFrame").removeAttribute("src");
    el("purchaseBillImage").removeAttribute("src");
    el("purchaseBillPdfFrame").hidden = true;
    el("purchaseBillImage").hidden = true;
    el("purchaseBillUnsupported").hidden = true;
    el("downloadPurchaseBill").hidden = true;
    el("downloadPurchaseBill").removeAttribute("href");
    if (state.purchaseBillObjectUrl) {
        URL.revokeObjectURL(state.purchaseBillObjectUrl);
        state.purchaseBillObjectUrl = null;
    }
}

async function openPurchaseBill(billId) {
    const bill = state.purchaseBills.find((entry) => String(entry.id) === String(billId));
    if (!bill) {
        setPurchaseBillsStatus("This bill is no longer in the current list. Refresh the bills list.", true);
        return;
    }
    const dialog = el("purchaseBillDialog");
    if (dialog.open) dialog.close();
    clearPurchaseBillPreview();
    el("purchaseBillDialogTitle").textContent = bill.billNumber || bill.fileName || "Purchase bill";
    el("purchaseBillPreviewStatus").textContent = "Loading bill file…";
    el("purchaseBillPreviewStatus").classList.remove("error");
    dialog.showModal();
    const token = state.token;
    const requestId = ++state.purchaseBillFileRequestId;
    try {
        const response = await fetch(`${API_BASE}/api/bills/${encodeURIComponent(bill.id)}/file`, {
            cache: "no-store",
            headers: { Authorization: `Bearer ${token}` }
        });
        if (!response.ok) {
            throw new Error(`Could not load bill file (HTTP ${response.status}): ${await responseError(response)}`);
        }
        const blob = await response.blob();
        if (requestId !== state.purchaseBillFileRequestId || !dialog.open || state.token !== token) return;
        const objectUrl = URL.createObjectURL(blob);
        state.purchaseBillObjectUrl = objectUrl;
        const contentType = (response.headers.get("Content-Type") || bill.contentType || blob.type || "")
            .split(";")[0].trim().toLowerCase();
        const filename = bill.fileName || `${bill.billNumber || "purchase-bill"}`;
        const download = el("downloadPurchaseBill");
        download.href = objectUrl;
        download.download = filename;
        download.hidden = false;

        if (contentType === "application/pdf") {
            const frame = el("purchaseBillPdfFrame");
            frame.title = `Purchase bill ${bill.billNumber || ""}`;
            frame.src = objectUrl;
            frame.hidden = false;
            el("purchaseBillPreviewStatus").textContent = "PDF preview ready.";
        } else if (contentType.startsWith("image/")) {
            const image = el("purchaseBillImage");
            image.alt = `Purchase bill ${bill.billNumber || ""}`;
            image.src = objectUrl;
            image.hidden = false;
            el("purchaseBillPreviewStatus").textContent = "Image preview ready.";
        } else {
            el("purchaseBillUnsupported").hidden = false;
            el("purchaseBillPreviewStatus").textContent = "Preview is unavailable for this file type. Download the file to view it.";
        }
    } catch (error) {
        if (requestId !== state.purchaseBillFileRequestId || !dialog.open || state.token !== token) return;
        const status = el("purchaseBillPreviewStatus");
        status.textContent = error.message;
        status.classList.add("error");
    }
}

async function uploadPurchaseBill(event) {
    event.preventDefault();
    if (state.role !== "ADMIN" || !state.token) {
        setPurchaseBillUploadStatus("Only an authenticated admin can upload bills.", true);
        return;
    }
    if (!state.purchaseBillViewers.length || !el("recipientViewerSelect").value) {
        setPurchaseBillUploadStatus("Select an active recipient viewer.", true);
        return;
    }
    const button = el("uploadPurchaseBillBtn");
    button.disabled = true;
    setPurchaseBillUploadStatus("Uploading bill…");
    try {
        const response = await fetch(`${API_BASE}/api/bills`, {
            method: "POST",
            headers: { Authorization: `Bearer ${state.token}` },
            body: new FormData(el("purchaseBillUploadForm"))
        });
        if (!response.ok) {
            throw new Error(`Could not upload bill (HTTP ${response.status}): ${await responseError(response)}`);
        }
        el("purchaseBillUploadForm").reset();
        setPurchaseBillUploadStatus("Bill uploaded and assigned to the selected viewer.");
        await loadPurchaseBills(el("purchaseBillsSearch").value);
    } catch (error) {
        setPurchaseBillUploadStatus(error.message, true);
    } finally {
        button.disabled = state.purchaseBillViewers.length === 0;
    }
}

async function downloadPurchaseBill(billId) {
    const bill = state.purchaseBills.find((entry) => String(entry.id) === String(billId));
    if (!bill || !state.token) return;
    try {
        const response = await fetch(`${API_BASE}/api/bills/${encodeURIComponent(bill.id)}/file`, {
            cache: "no-store",
            headers: { Authorization: `Bearer ${state.token}` }
        });
        if (!response.ok) {
            throw new Error(`Could not download bill (HTTP ${response.status}): ${await responseError(response)}`);
        }
        const objectUrl = URL.createObjectURL(await response.blob());
        const link = document.createElement("a");
        link.href = objectUrl;
        link.download = bill.fileName || `${bill.billNumber || "purchase-bill"}`;
        document.body.append(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
        setPurchaseBillsStatus(`Downloaded ${bill.fileName || bill.billNumber}.`);
    } catch (error) {
        setPurchaseBillsStatus(error.message, true);
    }
}

async function deletePurchaseBill(billId) {
    if (state.role !== "ADMIN" || !state.token) return;
    const bill = state.purchaseBills.find((entry) => String(entry.id) === String(billId));
    if (!bill || !window.confirm(`Delete purchase bill ${bill.billNumber || bill.id}?`)) return;
    try {
        const response = await fetch(`${API_BASE}/api/bills/${encodeURIComponent(bill.id)}`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${state.token}` }
        });
        if (!response.ok) {
            throw new Error(`Could not delete bill (HTTP ${response.status}): ${await responseError(response)}`);
        }
        setPurchaseBillsStatus(`Deleted bill ${bill.billNumber || bill.id}.`);
        await loadPurchaseBills(el("purchaseBillsSearch").value);
    } catch (error) {
        setPurchaseBillsStatus(error.message, true);
    }
}

function navigateToPurchaseBills() {
    if (state.role === "ANALYST") {
        navigateToDashboard("overallSummarySection");
        return;
    }
    el("dashboardView").hidden = true;
    el("datasetsView").hidden = true;
    el("explorerView").hidden = true;
    el("warehouseDriversView").hidden = true;
    el("profileView").hidden = true;
    el("reportsView").hidden = true;
    el("purchaseBillsView").hidden = false;
    el("breadcrumbCurrent").textContent = "Purchase Bills";
    el("topbarHeading").textContent = "Purchase Bills";
    setActiveNavigation("purchase-bills");
    history.replaceState(null, "", "#purchaseBillsView");
    window.scrollTo({ top: 0 });
    void loadPurchaseBills(el("purchaseBillsSearch").value);
    if (state.role === "ADMIN") void loadPurchaseBillViewers();
}

function openRouteFromLocation() {
    const path = window.location.pathname.toLowerCase();
    if (path === "/upload") navigateToDatasets();
    else if (path === "/warehouse") navigateToWarehouseDrivers();
    else if (path === "/market") navigateToDashboard("marketStudioSection");
    else if (path === "/reports") navigateToReports();
    else if (window.location.hash === "#datasetsView") navigateToDatasets();
    else if (window.location.hash === "#explorerView") navigateToExplorer();
    else if (window.location.hash === "#warehouseDriversView") navigateToWarehouseDrivers();
    else if (window.location.hash === "#reportsView") navigateToReports();
    else if (window.location.hash === "#purchaseBillsView") navigateToPurchaseBills();
    else if (window.location.hash === "#profileView") navigateToProfile();
    else if (window.location.hash === "#analyticsSection") navigateToDashboard("analyticsSection");
    else if (window.location.hash === "#tableauSection") navigateToDashboard("tableauSection");
    else if (window.location.hash === "#overallSummarySection") navigateToDashboard("overallSummarySection");
    else if (window.location.hash === "#marketStudioSection") navigateToDashboard("marketStudioSection");
    else if (state.role === "ANALYST") navigateToDashboard("overallSummarySection");
    else navigateToDashboard("dashboardHome");
}

function setProfileStatus(elementId, message, status = "pending") {
    const element = el(elementId);
    element.textContent = message;
    element.classList.remove("active", "error", "pending");
    element.classList.add(status);
}

async function loadProfileDetails() {
    const token = state.token;
    el("profileName").textContent = state.username || (token ? "Unknown user" : "Local workspace");
    el("profileEmail").textContent = state.email || "Email not available";
    el("profileApiEndpoint").textContent = API_BASE;
    const initials = (state.username || "Corevista").trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
    el("profileAvatar").textContent = initials || "C";
    updateDatasetSummary();
    if (!token) {
        setProfileStatus("profileAuthStatus", "Not required for local tools", "active");
        setProfileStatus("profileApiStatus", "Sign in only to access protected dataset APIs", "pending");
        return;
    }
    setProfileStatus("profileAuthStatus", "Checking token…", "pending");
    setProfileStatus("profileApiStatus", "Checking connection…");

    try {
        const headers = token ? { Authorization: `Bearer ${token}` } : {};
        const response = await fetch(`${API_BASE}/api/auth/me`, { cache: "no-store", headers });
        if (state.token !== token) return;
        if (response.ok) {
            const profile = await response.json();
            if (state.token !== token) return;
            state.authValid = true;
            state.username = profile.username || state.username;
            state.email = profile.email || "";
            localStorage.setItem("cv_username", state.username);
            if (state.email) localStorage.setItem("cv_email", state.email);
            else localStorage.removeItem("cv_email");
            el("profileName").textContent = state.username || "Unknown user";
            el("profileEmail").textContent = state.email || "Email not available";
            const nameParts = (state.username || "Corevista").trim().split(/\s+/).slice(0, 2);
            el("profileAvatar").textContent = nameParts.map((part) => part[0]).join("").toUpperCase() || "C";
            setProfileStatus("profileAuthStatus", "Active", "active");
            setProfileStatus("profileApiStatus", "Connected", "active");
            updateAuthUI();
            return;
        }

        if (response.status === 401) {
            logoutUser("Your session expired. Sign in again to continue.");
            return;
        }
        if (response.status === 403) {
            state.authValid = true;
            updateAuthUI();
        }
        if (response.status === 403) {
            setProfileStatus("profileAuthStatus", "Not authorized", "error");
            setProfileStatus("profileApiStatus", "Connected · access denied", "active");
        } else {
            state.authValid = null;
            setProfileStatus("profileAuthStatus", token ? "Unable to verify" : "Missing", token ? "pending" : "error");
            setProfileStatus("profileApiStatus", `Responded with HTTP ${response.status}`, "error");
        }
        updateAuthUI();
    } catch (error) {
        state.authValid = null;
        setProfileStatus("profileAuthStatus", token ? "Unable to verify" : "Missing", token ? "pending" : "error");
        setProfileStatus("profileApiStatus", "Unavailable · check the backend server", "error");
        updateAuthUI();
    }
}

function localReportsStorageKey() {
    return `cv_custom_reports_${state.username || "anonymous"}`;
}

function setReportsNotice(message, status = "") {
    const notice = el("reportsSourceNotice");
    notice.textContent = message;
    notice.classList.remove("local", "error", "remote");
    if (status) notice.classList.add(status);
}

function useLocalReports(reason) {
    state.reportsStorageMode = "local";
    try {
        const saved = localStorage.getItem(localReportsStorageKey());
        const parsed = saved ? JSON.parse(saved) : [];
        if (!Array.isArray(parsed)) throw new Error("Saved report data is not a list.");
        state.reports = parsed;
        setReportsNotice(`${reason} Reports are being saved in this browser.`, "local");
        renderReportsList();
    } catch (error) {
        state.reports = [];
        setReportsNotice(`Could not read local saved reports: ${error.message}`, "error");
        renderReportsList();
    }
}

async function loadReports() {
    if (!state.token || state.reportsLoading) return;
    const token = state.token;
    state.reportsLoading = true;
    try {
        const response = await fetch(`${API_BASE}/api/reports`, {
            cache: "no-store",
            headers: { Authorization: `Bearer ${token}` }
        });
        if (state.token !== token) return;
        if (response.status === 404 || response.status === 405 || response.status >= 500) {
            useLocalReports(`The custom reports API is unavailable (HTTP ${response.status}).`);
            return;
        }
        if (!response.ok) {
            setReportsNotice(`Could not load reports (HTTP ${response.status}): ${await responseError(response)}`, "error");
            return;
        }
        const reports = await response.json();
        if (!Array.isArray(reports)) throw new Error("The reports API returned an unexpected response.");
        state.reports = reports;
        state.reportsStorageMode = "remote";
        setReportsNotice("Saved reports are synced with Corevista.", "remote");
        renderReportsList();
    } catch (error) {
        if (state.token !== token) return;
        if (error instanceof TypeError) {
            useLocalReports("The reports API could not be reached.");
        } else {
            setReportsNotice(`Could not load reports: ${error.message}`, "error");
        }
    } finally {
        state.reportsLoading = false;
        if (state.token && state.token !== token && !el("reportsView").hidden) {
            void loadReports();
        }
    }
}

function reportFilters(report) {
    const value = report.filters_json ?? report.filtersJson ?? "{}";
    if (value && typeof value === "object") return value;
    return JSON.parse(value || "{}");
}

function summarizeReportFilters(report) {
    try {
        const filters = reportFilters(report);
        const searchTerm = filters.searchTerm || filters.search || "";
        const column = filters.searchColumn || filters.column || "__ALL__";
        const searchSummary = !searchTerm
            ? "All rows"
            : column === "__ALL__"
                ? `Search: ${searchTerm}`
                : `${column} contains “${searchTerm}”`;
        const snapshot = filters.marketSnapshot;
        if (snapshot?.date) {
            return `${searchSummary} · ${snapshot.date} · ${snapshot.mode || "baseline"}`;
        }
        return searchSummary;
    } catch {
        return "Saved filter configuration is invalid";
    }
}

function renderReportsList() {
    const container = el("reportsList");
    const query = el("reportsSearchInput").value.trim().toLowerCase();
    container.replaceChildren();
    const visibleReports = state.reports.filter((report) =>
        String(report.title || "").toLowerCase().includes(query)
        || String(report.dataset_name || "").toLowerCase().includes(query)
        || String(report.dataset_id ?? report.datasetId ?? "").toLowerCase().includes(query)
    );
    if (!visibleReports.length) {
        const empty = document.createElement("div");
        empty.className = "reports-empty";
        empty.textContent = state.reports.length ? "No saved reports match this filter." : "No saved reports yet. Create a report view to get started.";
        container.append(empty);
        return;
    }

    visibleReports.forEach((report) => {
        const card = document.createElement("article");
        card.className = "saved-report-card";
        const info = document.createElement("div");
        info.className = "saved-report-info";
        const title = document.createElement("h3");
        title.textContent = report.title || "Untitled report";
        const details = document.createElement("p");
        const datasetId = report.dataset_id ?? report.datasetId ?? "—";
        const date = report.created_at || report.createdAt;
        const created = date ? new Date(date).toLocaleDateString() : "Saved report";
        details.textContent = `${report.dataset_name || `Dataset #${datasetId}`} · ${created}`;
        const filters = document.createElement("span");
        filters.className = "saved-report-filter-summary";
        filters.textContent = summarizeReportFilters(report);
        info.append(title, details, filters);

        const actions = document.createElement("div");
        actions.className = "saved-report-actions";
        const reportActions = [
            ["View", () => applyReport(report), "primary"],
            ["CSV", () => exportReport(report, "csv"), "secondary"],
            ["JSON", () => exportReport(report, "json"), "secondary"]
        ];
        if (state.role === "ADMIN") {
            reportActions.push(["Delete", () => deleteReport(report), "delete"]);
        }
        reportActions.forEach(([label, action, style]) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = `report-action ${style}`;
            button.textContent = label;
            button.addEventListener("click", action);
            actions.append(button);
        });
        card.append(info, actions);
        container.append(card);
    });
}

async function createReport(event) {
    event.preventDefault();
    if (!["ADMIN", "ANALYST"].includes(state.role)) {
        setReportFormStatus("Your role does not allow creating reports.", true);
        return;
    }
    const title = el("reportTitleInput").value.trim();
    const datasetId = el("reportDatasetSelect").value;
    if (!title || !datasetId) {
        setReportFormStatus("Enter a report name and select a dataset.", true);
        return;
    }
    if (!state.token) {
        setReportFormStatus("Your session is unavailable. Log in again to save reports.", true);
        return;
    }
    if (String(el("datasetId").value) !== String(datasetId)) {
        const loaded = await loadDatasetById(datasetId);
        if (!loaded) {
            setReportFormStatus(`Could not load Dataset #${datasetId} for this report.`, true);
            return;
        }
    }

    const config = {
        searchTerm: el("reportSearchInput").value.trim(),
        searchColumn: state.columns.includes(el("reportColumnSelect").value)
            ? el("reportColumnSelect").value
            : "__ALL__",
        marketSnapshot: {
            date: state.marketDate,
            mode: state.marketMode,
            factors: { ...state.marketFactors }
        }
    };
    const payload = {
        dataset_id: Number(datasetId),
        title,
        filters_json: JSON.stringify(config)
    };

    const token = state.token;
    el("saveReportBtn").disabled = true;
    el("saveReportBtn").textContent = "Saving…";
    try {
        let report;
        if (state.reportsStorageMode === "local") {
            report = createLocalReport(payload);
        } else {
            const response = await fetch(`${API_BASE}/api/reports`, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify(payload)
            });
            if (!response.ok) throw new Error(`Could not save report (HTTP ${response.status}): ${await responseError(response)}`);
            report = await response.json();
        }
        if (state.token !== token) return;
        state.reports.unshift(report);
        renderReportsList();
        el("reportTitleInput").value = "";
        setReportFormStatus(`Saved “${title}”.`, false);
    } catch (error) {
        setReportFormStatus(error instanceof TypeError
            ? "Could not connect to save this report. Your report was not saved."
            : error.message, true);
    } finally {
        el("saveReportBtn").disabled = !state.token;
        el("saveReportBtn").textContent = "Save Report View";
    }
}

function createLocalReport(payload) {
    const report = {
        id: `local-${Date.now()}`,
        title: payload.title,
        dataset_id: payload.dataset_id,
        dataset_name: state.activeDatasetName,
        filters_json: payload.filters_json,
        created_at: new Date().toISOString(),
        local: true
    };
    const saved = [report, ...state.reports];
    localStorage.setItem(localReportsStorageKey(), JSON.stringify(saved));
    setReportsNotice("Reports are saved locally in this browser.", "local");
    return report;
}

function setReportFormStatus(message, isError = false) {
    const status = el("reportFormStatus");
    status.textContent = message;
    status.classList.toggle("error", isError);
}

async function applyReport(report) {
    const datasetId = String(report.dataset_id ?? report.datasetId ?? "");
    if (!datasetId) {
        setReportsNotice("This report is missing its dataset ID and cannot be opened.", "error");
        return;
    }
    try {
        if (String(el("datasetId").value) !== datasetId && !await loadDatasetById(datasetId)) return;
        const filters = reportFilters(report);
        await applyReportMarketSnapshot(filters);
        el("searchInput").value = filters.searchTerm || filters.search || "";
        const column = filters.searchColumn || filters.column || "__ALL__";
        el("columnFilter").value = state.columns.includes(column) ? column : "__ALL__";
        updateSearchPlaceholder();
        applyFilterAndSort();
        navigateToExplorer();
    } catch (error) {
        setReportsNotice(`Could not open this report: ${error.message}`, "error");
    }
}

async function applyReportMarketSnapshot(filters) {
    const snapshot = filters?.marketSnapshot;
    if (!snapshot || typeof snapshot !== "object") return;
    if (typeof snapshot.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(snapshot.date)) {
        state.marketDate = snapshot.date;
    }
    if (["baseline", "feed", "custom"].includes(snapshot.mode)) {
        state.marketMode = snapshot.mode;
    }
    if (snapshot.factors && typeof snapshot.factors === "object") {
        MARKET_FACTOR_KEYS.forEach((key) => {
            const value = Number(snapshot.factors[key]);
            if (Number.isFinite(value)) state.marketFactors[key] = value;
        });
    }
    renderMarketControls();
    await applyMarketMode();
}

async function rowsForReport(report) {
    const datasetId = String(report.dataset_id ?? report.datasetId ?? "");
    if (!datasetId) throw new Error("This report is missing its dataset ID.");
    if (String(el("datasetId").value) !== datasetId && !await loadDatasetById(datasetId)) {
        throw new Error(`Could not load Dataset #${datasetId}.`);
    }
    const filters = reportFilters(report);
    await applyReportMarketSnapshot(filters);
    const query = String(filters.searchTerm || filters.search || "").toLowerCase();
    const requestedColumn = filters.searchColumn || filters.column || "__ALL__";
    const column = requestedColumn === "__ALL__" || state.columns.includes(requestedColumn)
        ? requestedColumn
        : "__ALL__";
    const rows = state.rawRows.filter((row) => {
        if (!query) return true;
        if (column !== "__ALL__") return searchableValue(row?.[column]).toLowerCase().includes(query);
        return state.columns.some((key) => searchableValue(row?.[key]).toLowerCase().includes(query));
    });
    return { rows, datasetId, filters: { ...filters, searchColumn: column } };
}

async function exportReport(report, format) {
    try {
        const { rows, datasetId, filters } = await rowsForReport(report);
        const columns = Array.from(new Set(rows.flatMap((row) => Object.keys(row || {}))));
        const safeTitle = String(report.title || "report").replace(/[^\w.-]+/g, "_");
        let contents;
        let mimeType;
        let extension;
        if (format === "json") {
            contents = JSON.stringify({
                report: { title: report.title, datasetId, filters },
                rowCount: rows.length,
                rows
            }, null, 2);
            mimeType = "application/json";
            extension = "json";
        } else {
            const escapeCsv = (value) => `"${searchableValue(value).replace(/"/g, '""')}"`;
            contents = [
                columns.map(escapeCsv).join(","),
                ...rows.map((row) => columns.map((column) => escapeCsv(row?.[column])).join(","))
            ].join("\r\n");
            mimeType = "text/csv;charset=utf-8";
            extension = "csv";
        }
        downloadFile(contents, mimeType, `corevista_${safeTitle}_${datasetId}.${extension}`);
        setReportsNotice(`Exported ${rows.length.toLocaleString()} rows from “${report.title}” as ${extension.toUpperCase()}.`, state.reportsStorageMode);
    } catch (error) {
        setReportsNotice(`Could not export this report: ${error.message}`, "error");
    }
}

async function deleteReport(report) {
    if (state.role !== "ADMIN") {
        setReportsNotice("Your role does not allow deleting reports.", "error");
        return;
    }
    try {
        if (report.local || String(report.id).startsWith("local-") || state.reportsStorageMode === "local") {
            state.reports = state.reports.filter((item) => item.id !== report.id);
            localStorage.setItem(localReportsStorageKey(), JSON.stringify(state.reports));
        } else {
            const response = await fetch(`${API_BASE}/api/reports/${encodeURIComponent(report.id)}`, {
                method: "DELETE",
                headers: { Authorization: `Bearer ${state.token}` }
            });
            if (!response.ok) throw new Error(`Could not delete report (HTTP ${response.status}): ${await responseError(response)}`);
            state.reports = state.reports.filter((item) => String(item.id) !== String(report.id));
        }
        renderReportsList();
        setReportsNotice(`Deleted “${report.title}”.`, state.reportsStorageMode);
    } catch (error) {
        setReportsNotice(`Could not delete this report: ${error.message}`, "error");
    }
}

function analyzeSchema(rows) {
    const colSet = new Set();
    rows.forEach((r) => Object.keys(r || {}).forEach((k) => colSet.add(k)));
    const previousColumns = state.columns;
    const previousVisibleColumns = state.visibleColumns;
    const columns = Array.from(colSet);
    const sameSchema = previousColumns.length === columns.length
        && previousColumns.every((column, index) => column === columns[index]);
    const retainedVisibleColumns = columns.filter((column) => previousVisibleColumns.includes(column));
    state.columns = columns;
    state.visibleColumns = previousColumns.length === 0
        || (!sameSchema && retainedVisibleColumns.length === 0)
        ? [...columns]
        : retainedVisibleColumns;
    if (!state.columns.includes(state.sortCol)) {
        state.sortCol = null;
        state.sortAsc = true;
    }

    state.numericCols = [];
    state.categoryCols = [];
    renderColumnPicker();
    renderReportColumnOptions();

    state.columns.forEach((col) => {
        let numCount = 0;
        let nonEmpty = 0;
        rows.forEach((r) => {
            const val = r?.[col];
            if (val !== null && val !== undefined && String(val).trim() !== "") {
                nonEmpty++;
                if (numericValue(val) !== null) numCount++;
            }
        });
        if (nonEmpty > 0 && numCount / nonEmpty >= 0.8 && !col.toLowerCase().includes("id")) {
            state.numericCols.push(col);
        } else {
            state.categoryCols.push(col);
        }
    });

    populateSelect("columnFilter", ["__ALL__", ...state.columns], (v) =>
        v === "__ALL__" ? "All Columns" : v
    );
    updateSearchPlaceholder();
    populateSelect("catColSelect", state.categoryCols.length ? state.categoryCols : state.columns);
    populateSelect("numColSelect", state.numericCols.length ? state.numericCols : state.columns);
}

function updateColumnPickerSummary() {
    const selectedCount = state.visibleColumns.length;
    const totalCount = state.columns.length;
    const summary = el("columnPickerSummary");
    summary.textContent = totalCount === 0
        ? "No columns"
        : selectedCount === totalCount
            ? `All columns (${totalCount})`
            : `${selectedCount} of ${totalCount} columns`;
    el("selectAllColumnsBtn").disabled = totalCount === 0 || selectedCount === totalCount;
    el("clearVisibleColumnsBtn").disabled = selectedCount === 0;
}

function renderColumnPicker() {
    const options = el("columnPickerOptions");
    options.replaceChildren();
    state.columns.forEach((column) => {
        const label = document.createElement("label");
        label.className = "column-picker-option";
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = state.visibleColumns.includes(column);
        checkbox.setAttribute("aria-label", `Show ${column}`);
        checkbox.addEventListener("change", () => {
            const selected = new Set(state.visibleColumns);
            if (checkbox.checked) selected.add(column);
            else selected.delete(column);
            state.visibleColumns = state.columns.filter((item) => selected.has(item));
            updateColumnPickerSummary();
            renderTable();
            el("exportCsvBtn").disabled = !state.filteredRows.length || !state.visibleColumns.length;
        });
        const name = document.createElement("span");
        name.textContent = column;
        label.append(checkbox, name);
        options.append(label);
    });
    updateColumnPickerSummary();
}

function populateSelect(selectId, items, labelFn = (x) => x) {
    const sel = el(selectId);
    const prev = sel.value;
    sel.replaceChildren();
    items.forEach((item) => {
        const option = document.createElement("option");
        option.value = item;
        option.textContent = labelFn(item);
        sel.append(option);
    });
    if (items.includes(prev)) sel.value = prev;
}

function updateSearchPlaceholder() {
    const column = el("columnFilter").value;
    const label = column && column !== "__ALL__"
        ? `Search rows in ${column}...`
        : "Search rows across all columns...";
    el("searchInput").placeholder = label;
    el("searchInput").setAttribute("aria-label", label.replace(/\.\.\.$/, ""));
}

function numericValue(value) {
    if (value === null || value === undefined || String(value).trim() === "") return null;
    const number = Number(typeof value === "string" ? value.replace(/,/g, "") : value);
    return Number.isFinite(number) ? number : null;
}

function searchableValue(value) {
    if (value === null || value === undefined) return "";
    if (typeof value === "object") {
        try {
            return JSON.stringify(value);
        } catch {
            return String(value);
        }
    }
    return String(value);
}

function formatCellValue(value, column) {
    if (value === null || value === undefined || value === "") return "—";
    if (state.numericCols.includes(column)) {
        const number = numericValue(value);
        if (number !== null) {
            return number.toLocaleString(undefined, { maximumFractionDigits: 3 });
        }
    }
    return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function applyFilterAndSort() {
    const query = el("searchInput").value.trim().toLowerCase();
    const targetCol = el("columnFilter").value;

    let result = state.rawRows.filter((row) => {
        if (!query) return true;
        if (targetCol && targetCol !== "__ALL__") {
            return searchableValue(row?.[targetCol]).toLowerCase().includes(query);
        }
        return state.columns.some((c) => searchableValue(row?.[c]).toLowerCase().includes(query));
    });

    if (state.sortCol) {
        const col = state.sortCol;
        const dir = state.sortAsc ? 1 : -1;
        result = [...result].sort((a, b) => {
            const va = a?.[col] ?? "";
            const vb = b?.[col] ?? "";
            const na = numericValue(va);
            const nb = numericValue(vb);
            if (na !== null && nb !== null) {
                return (na - nb) * dir;
            }
            return String(va).localeCompare(String(vb)) * dir;
        });
    }

    state.filteredRows = result;
    state.currentPage = 1;
    el("rowCounter").textContent = `Showing ${result.length} of ${state.rawRows.length} rows`;
    updateKPIs();
    renderTable();
    renderCharts();
    renderMarketKpis();
}

function updateKPIs() {
    const rows = state.rawRows;
    const visibleRatio = rows.length ? state.filteredRows.length / rows.length : 0;
    el("kpiRows").textContent = rows.length.toLocaleString();
    el("kpiTotalSub").textContent = `${state.filteredRows.length.toLocaleString()} visible with current filters`;
    el("rowsRing").style.setProperty("--progress", `${Math.round(visibleRatio * 100)}%`);
    el("rowsRing").setAttribute("aria-label", `${Math.round(visibleRatio * 100)} percent of records visible`);
    el("kpiCols").textContent = state.columns.length;
    el("columnProgress").style.width = `${Math.min(state.columns.length * 10, 100)}%`;
    el("exportCsvBtn").disabled = !state.filteredRows.length || !state.visibleColumns.length;

    const numCol = el("numColSelect").value;
    const nums = numCol ? rows.map((r) => numericValue(r?.[numCol])).filter((n) => n !== null) : [];
    if (nums.length) {
        const sum = nums.reduce((a, b) => a + b, 0);
        const avg = sum / nums.length;
        el("kpiNumLabel").textContent = `Total ${numCol}`;
        el("kpiNumSum").textContent = sum.toLocaleString(undefined, { maximumFractionDigits: 2 });
        el("kpiNumAvg").textContent = `Avg: ${avg.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
        el("numericProgress").style.width = `${rows.length ? Math.round((nums.length / rows.length) * 100) : 0}%`;
    } else {
        el("kpiNumLabel").textContent = numCol ? `Total ${numCol}` : "Numeric Metric Total";
        el("kpiNumSum").textContent = "—";
        el("kpiNumAvg").textContent = numCol && rows.length ? "No numeric values" : "Avg: —";
        el("numericProgress").style.width = "0%";
    }

    const catCol = el("catColSelect").value;
    if (catCol && rows.length) {
        const counts = new Map();
        rows.forEach((r) => {
            const key = String(r?.[catCol] ?? "N/A");
            counts.set(key, (counts.get(key) || 0) + 1);
        });
        const entries = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
        el("kpiCatLabel").textContent = `Unique ${catCol}`;
        el("kpiCatCount").textContent = entries.length;
        el("kpiTopCat").textContent = entries[0] ? `Top: ${entries[0][0]} (${entries[0][1]})` : "Top: —";
        const topShare = entries[0] ? entries[0][1] / rows.length : 0;
        el("categoryProgress").style.width = `${Math.round(topShare * 100)}%`;
    } else {
        el("kpiCatLabel").textContent = catCol ? `Unique ${catCol}` : "Distinct Categories";
        el("kpiCatCount").textContent = "—";
        el("kpiTopCat").textContent = "Top: —";
        el("categoryProgress").style.width = "0%";
    }
    renderNumericSummaries();
    updateOverallSummary();
}

async function refreshOverallAnomalyInsight(force = false) {
    const datasetId = el("datasetId")?.value || "";
    if (!state.token || !datasetId) return;
    const cacheKey = `${datasetId}:Total_Sales_Revenue_INR:2.5`;
    if (!force && state.overallInsightsAnomalyKey === cacheKey) return;
    state.overallInsightsAnomalyKey = cacheKey;

    try {
        const response = await fetch(
            `${API_BASE}/api/datasets/${encodeURIComponent(datasetId)}/anomalies?metric=Total_Sales_Revenue_INR&sensitivity=2.5`,
            { cache: "no-store", headers: { Authorization: `Bearer ${state.token}` } }
        );
        if (!response.ok) return;
        const payload = await response.json();
        const container = el("overallInsightsList");
        if (!container) return;
        const existing = Array.from(container.querySelectorAll(".overall-insight"))
            .map((item) => item.textContent);
        const anomalyText = Number(payload.anomalyCount) > 0
            ? `${payload.anomalyCount} sales exception(s) were detected by median absolute deviation analysis.`
            : "No sales revenue exceptions were detected by median absolute deviation analysis.";
        if (!existing.some((text) => text === anomalyText)) {
            const item = document.createElement("div");
            item.className = `overall-insight ${Number(payload.anomalyCount) > 0 ? "warning" : "success"}`;
            item.textContent = anomalyText;
            container.append(item);
        }
    } catch {
        // Keep the local, data-derived insights visible if anomaly analysis is unavailable.
    }
}

function formatSummaryMetric(value) {
    if (!Number.isFinite(value)) return "—";
    return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function updateOverallSummary() {
    const id = el("datasetId")?.value || "";
    const rows = state.filteredRows;
    const datasetName = state.activeDatasetName || (id ? `Dataset ${id}` : "");

    if (!id || !state.activeDatasetId) {
        el("overallSummaryDataset").textContent = "Select a dataset to generate a live summary.";
        el("summaryDatasetName").textContent = "No dataset";
        el("summaryDatasetMeta").textContent = "0 rows · 0 fields";
        el("summaryCoverage").textContent = "—";
        el("summaryCoverageMeta").textContent = "Date range unavailable";
        el("summaryMetricValue").textContent = "—";
        el("summaryMetricMeta").textContent = "No numeric metric selected";
        el("summaryCategoryValue").textContent = "—";
        el("summaryCategoryMeta").textContent = "No category selected";
        el("overallSummaryNarrative").textContent =
            "Load an authorized dataset to summarize its records, coverage, and key measures.";
        el("overallInsightsList").innerHTML =
            '<p class="insights-empty">Dataset insights will appear here after loading.</p>';
        return;
    }
    if (!rows.length) {
        const datasetName = state.activeDatasetName || `Dataset ${id}`;
        el("overallSummaryDataset").textContent = `${datasetName} · no records match the current filters`;
        el("summaryDatasetName").textContent = datasetName;
        el("summaryDatasetMeta").textContent = `0 matching rows · ${state.columns.length.toLocaleString()} fields`;
        el("summaryCoverage").textContent = "—";
        el("summaryCoverageMeta").textContent = "No matching records";
        el("summaryMetricValue").textContent = "—";
        el("summaryMetricMeta").textContent = "No matching numeric values";
        el("summaryCategoryValue").textContent = "—";
        el("summaryCategoryMeta").textContent = "No matching categories";
        el("overallSummaryNarrative").textContent =
            "The active dataset is loaded, but no records match the current filters.";
        el("overallInsightsList").innerHTML =
            '<p class="insights-empty">Clear or adjust filters to generate insights.</p>';
        return;
    }

    const dates = rows.map(rowDate).filter(Boolean).sort();
    const firstDate = dates[0] || "";
    const lastDate = dates[dates.length - 1] || "";
    const numCol = el("numColSelect")?.value || "";
    const catCol = el("catColSelect")?.value || "";
    const numericValues = numCol
        ? rows.map((row) => numericValue(row?.[numCol])).filter((value) => value !== null)
        : [];
    const numericTotal = numericValues.reduce((sum, value) => sum + value, 0);
    const numericAverage = numericValues.length ? numericTotal / numericValues.length : null;

    el("overallSummaryDataset").textContent =
        `${datasetName} · Live view of ${rows.length.toLocaleString()} matching records`;
    el("summaryDatasetName").textContent = datasetName;
    el("summaryDatasetMeta").textContent =
        `${rows.length.toLocaleString()} rows · ${state.columns.length.toLocaleString()} fields`;
    el("summaryCoverage").textContent =
        firstDate && lastDate ? `${firstDate} to ${lastDate}` : `${rows.length.toLocaleString()} records`;
    el("summaryCoverageMeta").textContent =
        firstDate && lastDate ? "Available date coverage" : "No date field detected";
    el("summaryMetricValue").textContent =
        numCol && numericAverage !== null ? formatSummaryMetric(numericAverage) : "—";
    el("summaryMetricMeta").textContent =
        numCol && numericAverage !== null
            ? `Average ${numCol}; total ${formatSummaryMetric(numericTotal)}`
            : "No numeric metric selected";

    let topCategory = "";
    let topCategoryCount = 0;
    if (catCol && rows.length) {
        const counts = new Map();
        rows.forEach((row) => {
            const key = String(row?.[catCol] ?? "N/A").trim() || "N/A";
            counts.set(key, (counts.get(key) || 0) + 1);
        });
        for (const [key, count] of counts.entries()) {
            if (count > topCategoryCount) {
                topCategory = key;
                topCategoryCount = count;
            }
        }
    }
    el("summaryCategoryValue").textContent = topCategory || "—";
    el("summaryCategoryMeta").textContent =
        topCategory
            ? `${topCategoryCount.toLocaleString()} records · ${((topCategoryCount / rows.length) * 100).toFixed(1)}%`
            : "No category selected";

    const insights = [];
    if (firstDate && lastDate) {
        insights.push({
            tone: "success",
            text: `Data coverage spans ${firstDate} through ${lastDate}.`
        });
    } else {
        insights.push({
            tone: "warning",
            text: "No usable date field was found, so time-based trends cannot be summarized."
        });
    }
    if (topCategory) {
        const share = (topCategoryCount / rows.length) * 100;
        insights.push({
            tone: share >= 50 ? "warning" : "success",
            text: `${topCategory} is the leading ${catCol}, representing ${share.toFixed(1)}% of matching records.`
        });
    }
    if (numCol && numericValues.length) {
        const midpoint = Math.floor(numericValues.length / 2);
        const firstValues = numericValues.slice(0, midpoint);
        const secondValues = numericValues.slice(midpoint);
        const firstAverage = firstValues.length
            ? firstValues.reduce((sum, value) => sum + value, 0) / firstValues.length
            : 0;
        const secondAverage = secondValues.length
            ? secondValues.reduce((sum, value) => sum + value, 0) / secondValues.length
            : 0;
        if (firstAverage > 0) {
            const change = ((secondAverage - firstAverage) / Math.abs(firstAverage)) * 100;
            insights.push({
                tone: change < 0 ? "warning" : "success",
                text: `${numCol} changed ${change >= 0 ? "+" : ""}${change.toFixed(1)}% between the first and second halves of the current view.`
            });
        } else {
            insights.push({
                tone: "success",
                text: `${numCol} has ${numericValues.length.toLocaleString()} usable numeric values in the current view.`
            });
        }
    } else {
        insights.push({
            tone: "warning",
            text: "Choose a numeric field to add measure-based insight."
        });
    }

    const missingCount = rows.reduce((count, row) => {
        return count + Object.values(row || {}).filter((value) => value === null || String(value).trim() === "").length;
    }, 0);
    insights.push({
        tone: missingCount ? "warning" : "success",
        text: missingCount
            ? `${missingCount.toLocaleString()} empty field values were detected across the current view.`
            : "No empty field values were detected across the current view."
    });

    el("overallSummaryNarrative").textContent =
        `${datasetName} contains ${rows.length.toLocaleString()} matching records across ${state.columns.length.toLocaleString()} fields.` +
        (numCol && numericAverage !== null
            ? ` The average ${numCol} is ${formatSummaryMetric(numericAverage)}, with a total of ${formatSummaryMetric(numericTotal)}.`
            : " Select a numeric field to calculate a measure-based summary.") +
        (topCategory ? ` The leading ${catCol} is ${topCategory}.` : "");

    el("overallInsightsList").replaceChildren();
    insights.slice(0, 5).forEach((insight) => {
        const item = document.createElement("div");
        item.className = `overall-insight ${insight.tone}`;
        item.textContent = insight.text;
        el("overallInsightsList").append(item);
    });
}

function assistantRows() {
    return state.filteredRows;
}

function assistantSelectedMetric(rows, question) {
    const requested = state.numericCols.find((column) =>
        question.includes(column.toLowerCase())
    );
    const metric = requested || el("numColSelect").value;
    if (!metric) return { metric: "", values: [] };
    return {
        metric,
        values: rows.map((row) => numericValue(row?.[metric])).filter((value) => value !== null)
    };
}

function assistantCategorySummary(rows) {
    const column = el("catColSelect").value;
    if (!column || !rows.length) return { column: "", value: "", count: 0, share: 0 };
    const counts = new Map();
    rows.forEach((row) => {
        const value = String(row?.[column] ?? "N/A").trim() || "N/A";
        counts.set(value, (counts.get(value) || 0) + 1);
    });
    const [value, count] = Array.from(counts.entries())
        .sort((left, right) => right[1] - left[1])[0] || ["", 0];
    return { column, value, count, share: rows.length ? count / rows.length : 0 };
}

function appendAssistantMessage(text, kind = "assistant", actions = []) {
    const conversation = el("assistantConversation");
    conversation.querySelector(".assistant-welcome")?.remove();
    const message = document.createElement("div");
    message.className = `assistant-message ${kind}`;
    message.textContent = text;
    conversation.append(message);

    if (actions.length) {
        const actionGroup = document.createElement("div");
        actionGroup.className = "assistant-actions";
        actions.forEach((action) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "assistant-action-button";
            button.dataset.assistantAction = action.id;
            button.textContent = action.label;
            actionGroup.append(button);
        });
        conversation.append(actionGroup);
    }
    conversation.scrollTop = conversation.scrollHeight;
}

function buildAssistantAnswer(question) {
    const rows = assistantRows();
    if (!state.activeDatasetId || !rows.length) {
        return {
            text: "Load a dataset and make sure the current filters include records before asking for dataset-specific insights.",
            actions: []
        };
    }

    const normalized = question.toLowerCase();
    const { metric, values } = assistantSelectedMetric(rows, normalized);
    const category = assistantCategorySummary(rows);
    const dateValues = rows.map(rowDate).filter(Boolean).sort();
    const missingValues = rows.reduce((total, row) =>
        total + Object.values(row || {}).filter((value) => value === null || String(value).trim() === "").length, 0);
    const observations = [
        `I analyzed ${rows.length.toLocaleString()} matching records from ${state.activeDatasetName || `Dataset ${state.activeDatasetId}`}.`
    ];

    if (metric && values.length) {
        const total = values.reduce((sum, value) => sum + value, 0);
        const average = total / values.length;
        observations.push(
            `${metric}: total ${formatSummaryMetric(total)}, average ${formatSummaryMetric(average)} across ${values.length.toLocaleString()} numeric values.`
        );
        if (values.length > 1 && (normalized.includes("trend") || normalized.includes("change") || normalized.includes("improv"))) {
            const split = Math.floor(values.length / 2);
            const first = values.slice(0, split);
            const second = values.slice(split);
            const firstAverage = first.reduce((sum, value) => sum + value, 0) / first.length;
            const secondAverage = second.reduce((sum, value) => sum + value, 0) / second.length;
            const change = firstAverage === 0 ? null : ((secondAverage - firstAverage) / Math.abs(firstAverage)) * 100;
            observations.push(change === null
                ? "The first-half average is zero, so a percentage trend comparison is not meaningful."
                : `The second half averages ${change >= 0 ? "+" : ""}${change.toFixed(1)}% versus the first half, based on the current row order.`);
        }
    } else {
        observations.push("No usable numeric values were found for the selected metric.");
    }

    if (category.value) {
        observations.push(
            `The leading ${category.column} is “${category.value}” (${category.count.toLocaleString()} records, ${(category.share * 100).toFixed(1)}%).`
        );
    }
    if (dateValues.length) {
        observations.push(`Date coverage in the current view: ${dateValues[0]} through ${dateValues[dateValues.length - 1]}.`);
    } else {
        observations.push("No parseable date values were found in the current view.");
    }
    observations.push(missingValues
        ? `${missingValues.toLocaleString()} empty cells were found; review these fields before relying on aggregate results.`
        : "No empty cells were detected in the current view.");

    const actions = [];
    if (category.value) actions.push({ id: "filter-top-category", label: `Filter to ${category.value}` });
    actions.push({ id: "export-current-view", label: "Export current view" });
    if (state.token) {
        if (normalized.includes("forecast") || normalized.includes("predict") || normalized.includes("sales")) {
            actions.push({ id: "run-forecast", label: "Run 30-day sales forecast" });
        }
        if (normalized.includes("anomal") || normalized.includes("exception") || normalized.includes("spike") || normalized.includes("investigat")) {
            actions.push({ id: "run-anomalies", label: "Check sales exceptions" });
        }
        if (normalized.includes("market") || normalized.includes("scenario") || normalized.includes("improv")) {
            actions.push({ id: "simulate-freight", label: "Try freight +6% scenario" });
        }
        if (!actions.some((action) => action.id === "run-forecast")) {
            actions.push({ id: "run-forecast", label: "Run 30-day sales forecast" });
        }
        if (!actions.some((action) => action.id === "run-anomalies")) {
            actions.push({ id: "run-anomalies", label: "Check sales exceptions" });
        }
    }

    if (normalized.includes("improv") || normalized.includes("suggest") || normalized.includes("recommend")) {
        const suggestions = [];
        if (missingValues) suggestions.push("review and fill the empty cells");
        if (category.share >= 0.5) suggestions.push(`check concentration in ${category.value}`);
        if (!dateValues.length) suggestions.push("add or validate a date field for trend analysis");
        if (!suggestions.length) suggestions.push("compare a sales forecast and exception analysis before changing operations");
        observations.push(`Suggested next steps: ${suggestions.join("; ")}.`);
    }

    return { text: observations.join("\n"), actions };
}

async function askDatasetAssistant(question) {
    const cleanedQuestion = question.trim();
    if (!cleanedQuestion) return;
    appendAssistantMessage(cleanedQuestion, "user");
    el("assistantQuestion").value = "";
    el("assistantStatus").textContent = "";
    const answer = buildAssistantAnswer(cleanedQuestion);
    appendAssistantMessage(answer.text, "assistant", answer.actions);
    if (!el("assistantUseAi").checked || !state.activeDatasetId || !assistantRows().length) return;
    if (!state.token) {
        el("assistantStatus").textContent = "Sign in before sending aggregate statistics to the configured AI provider.";
        el("assistantStatus").classList.add("error");
        return;
    }

    el("assistantStatus").classList.remove("error");
    el("assistantStatus").textContent = "Sending aggregate statistics to the configured AI provider…";
    try {
        const response = await fetch(`${API_BASE}/api/assistant/insights`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${state.token}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                question: cleanedQuestion,
                summary: buildAssistantSummaryPayload()
            })
        });
        if (!response.ok) {
            throw new Error(`AI request failed (HTTP ${response.status}): ${await responseError(response)}`);
        }
        const payload = await response.json();
        if (typeof payload.answer !== "string" || !payload.answer.trim()) {
            throw new Error("The AI provider returned an empty answer.");
        }
        appendAssistantMessage(payload.answer);
        el("assistantStatus").textContent = "";
    } catch (error) {
        el("assistantStatus").textContent = error.message;
        el("assistantStatus").classList.add("error");
        appendAssistantMessage(error.message, "error");
    }
}

function buildAssistantSummaryPayload() {
    const rows = assistantRows();
    const dates = rows.map(rowDate).filter(Boolean).sort();
    const { metric, values } = assistantSelectedMetric(rows, "");
    const total = values.reduce((sum, value) => sum + value, 0);
    const category = assistantCategorySummary(rows);
    const missingCellCount = rows.reduce((count, row) =>
        count + Object.values(row || {}).filter((value) => value === null || String(value).trim() === "").length, 0);
    return {
        datasetName: (state.activeDatasetName || `Dataset ${state.activeDatasetId}`).slice(0, 120),
        matchingRecordCount: rows.length,
        fieldCount: state.columns.length,
        startDate: dates[0] || "",
        endDate: dates[dates.length - 1] || "",
        metricName: metric.slice(0, 120),
        metricTotal: values.length ? total : null,
        metricAverage: values.length ? total / values.length : null,
        categoryName: category.column.slice(0, 120),
        topCategory: category.value.slice(0, 120),
        topCategorySharePercent: category.value ? category.share * 100 : null,
        missingCellCount
    };
}

async function runAssistantAction(actionId) {
    const datasetId = el("datasetId").value;
    const actionDescriptions = {
        "filter-top-category": "This will change the current on-screen filter only. It will not modify dataset records.",
        "export-current-view": "This will download the currently filtered rows and visible columns as a CSV file.",
        "run-forecast": "This will request a read-only 30-day sales forecast for the active dataset.",
        "run-anomalies": "This will request read-only sales revenue exception analysis for the active dataset.",
        "simulate-freight": "This will show a freight-cost +6% simulation in the current view. It will not update or save dataset rows."
    };
    const description = actionDescriptions[actionId];
    if (!description) return;
    if (!datasetId) {
        appendAssistantMessage("Select a dataset before running this action.", "error");
        return;
    }
    if (!window.confirm(`${description}\n\nContinue?`)) return;

    const buttons = Array.from(el("assistantConversation").querySelectorAll(`[data-assistant-action="${actionId}"]`));
    buttons.forEach((button) => { button.disabled = true; });
    el("assistantStatus").classList.remove("error");
    el("assistantStatus").textContent = "Running the confirmed action…";
    try {
        if (actionId === "filter-top-category") {
            const rows = assistantRows();
            const category = assistantCategorySummary(rows);
            if (!category.value) throw new Error("No category is available to filter.");
            el("columnFilter").value = category.column;
            el("searchInput").value = category.value;
            updateSearchPlaceholder();
            applyFilterAndSort();
            navigateToExplorer();
            appendAssistantMessage(
                `Applied a local filter for ${category.column} = “${category.value}”. ${state.filteredRows.length.toLocaleString()} records match.`
            );
        } else if (actionId === "export-current-view") {
            if (!state.filteredRows.length || !state.visibleColumns.length) {
                throw new Error("There are no filtered rows or visible columns to export.");
            }
            exportFilteredCSV();
            appendAssistantMessage(`Exported ${state.filteredRows.length.toLocaleString()} filtered records as CSV.`);
        } else if (actionId === "run-forecast") {
            if (!state.token) throw new Error("Sign in to run a sales forecast.");
            const response = await fetch(
                `${API_BASE}/api/datasets/${encodeURIComponent(datasetId)}/sales-forecast?horizonDays=30&alpha=10`,
                { cache: "no-store", headers: { Authorization: `Bearer ${state.token}` } }
            );
            if (!response.ok) throw new Error(`Forecast request failed (HTTP ${response.status}): ${await responseError(response)}`);
            const result = await response.json();
            const total = result.summary?.totalPredictedRevenueINR;
            const average = result.summary?.averageDailyRevenueINR;
            appendAssistantMessage(
                Number.isFinite(total)
                    ? `30-day forecast for ${state.activeDatasetName || `Dataset ${datasetId}`}: predicted total sales ${formatSummaryMetric(total)} and daily average ${formatSummaryMetric(average)}. This is a read-only estimate.`
                    : "The forecast completed, but its response did not contain the expected summary values.",
                Number.isFinite(total) ? "assistant" : "error"
            );
        } else if (actionId === "run-anomalies") {
            if (!state.token) throw new Error("Sign in to run sales exception analysis.");
            const response = await fetch(
                `${API_BASE}/api/datasets/${encodeURIComponent(datasetId)}/anomalies?metric=Total_Sales_Revenue_INR&sensitivity=2.5`,
                { cache: "no-store", headers: { Authorization: `Bearer ${state.token}` } }
            );
            if (!response.ok) throw new Error(`Exception analysis failed (HTTP ${response.status}): ${await responseError(response)}`);
            const result = await response.json();
            const anomalies = Array.isArray(result.anomalies) ? result.anomalies : [];
            const details = anomalies.slice(0, 3).map((item) =>
                `${item.date}: ${item.anomalyType} ${Math.abs(Number(item.deviationPercent) || 0).toFixed(1)}%`
            );
            appendAssistantMessage(
                result.anomalyCount
                    ? `${result.anomalyCount} unusual sales day(s) found. ${details.length ? `Examples: ${details.join("; ")}.` : ""}`
                    : "No unusual sales days were detected with the selected analysis sensitivity."
            );
        } else if (actionId === "simulate-freight") {
            if (!state.token) throw new Error("Sign in to run a market simulation.");
            state.marketFactors = Object.fromEntries(MARKET_FACTOR_KEYS.map((key) => [key, 0]));
            state.marketFactors.freightDeltaPct = 6;
            state.marketMode = "custom";
            renderMarketControls();
            const loaded = await applyMarketMode();
            if (!loaded) throw new Error("The freight simulation did not load. Check the backend connection and try again.");
            navigateToDashboard("overallSummarySection");
            appendAssistantMessage("Loaded the existing freight-cost +6% simulation into the current view. This is a scenario preview, not a saved dataset change.");
        }
        el("assistantStatus").textContent = "";
    } catch (error) {
        el("assistantStatus").textContent = error.message;
        el("assistantStatus").classList.add("error");
        appendAssistantMessage(error.message, "error");
    } finally {
        buttons.forEach((button) => { button.disabled = false; });
    }
}

function renderNumericSummaries() {
    const container = el("numericSummaryCards");
    container.replaceChildren();
    const metrics = state.numericCols.filter((column) => column !== el("numColSelect").value);
    container.hidden = metrics.length === 0;

    metrics.forEach((column) => {
        const values = state.rawRows
            .map((row) => numericValue(row?.[column]))
            .filter((value) => value !== null);
        if (!values.length) return;
        const total = values.reduce((sum, value) => sum + value, 0);
        const average = total / values.length;
        const card = document.createElement("article");
        card.className = "metric-summary";
        const title = document.createElement("span");
        title.className = "metric-summary-label";
        title.textContent = column;
        const totalText = document.createElement("strong");
        totalText.textContent = total.toLocaleString(undefined, { maximumFractionDigits: 2 });
        const averageText = document.createElement("span");
        averageText.className = "metric-summary-average";
        averageText.textContent = `Average ${average.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
        card.append(title, totalText, averageText);
        container.append(card);
    });
}

function renderTable() {
    const container = el("tableContainer");
    const rows = state.filteredRows;
    const visibleColumns = state.columns.filter((column) => state.visibleColumns.includes(column));
    const pageCount = rows.length ? Math.ceil(rows.length / state.pageSize) : 0;
    state.currentPage = Math.min(Math.max(state.currentPage, 1), Math.max(pageCount, 1));
    const start = (state.currentPage - 1) * state.pageSize;
    const pageRows = rows.slice(start, start + state.pageSize);
    const end = Math.min(start + pageRows.length, rows.length);
    const showing = rows.length ? `Showing ${start + 1}–${end} of ${rows.length} matching rows` : "Showing 0 rows";
    el("tablePageSummary").textContent = showing;
    el("paginationSummary").textContent = `${rows.length.toLocaleString()} rows · ${visibleColumns.length.toLocaleString()} of ${state.columns.length.toLocaleString()} columns`;
    el("pageIndicator").textContent = pageCount ? `Page ${state.currentPage} of ${pageCount}` : "Page 0 of 0";
    el("previousPageBtn").disabled = !pageCount || state.currentPage <= 1;
    el("nextPageBtn").disabled = !pageCount || state.currentPage >= pageCount;
    if (!rows.length) {
        container.innerHTML = `<div class="empty-state">${escapeHtml(state.rawRows.length ? "No rows match the current search." : state.emptyTableMessage)}</div>`;
        return;
    }
    if (!visibleColumns.length) {
        container.innerHTML = '<div class="empty-state">Select one or more columns to display these rows.</div>';
        return;
    }

    const thead = `<thead><tr>${visibleColumns
        .map((col) => {
            const arrow = state.sortCol === col ? (state.sortAsc ? " ▲" : " ▼") : "";
            const sort = state.sortCol === col ? (state.sortAsc ? "ascending" : "descending") : "none";
            return `<th data-col="${escapeHtml(col)}" tabindex="0" role="button" aria-sort="${sort}" title="Sort by ${escapeHtml(col)}">${escapeHtml(col)}${arrow}</th>`;
        })
        .join("")}</tr></thead>`;

    const tbody = `<tbody>${pageRows
        .map(
            (row, pageIndex) => {
                const rowIndex = start + pageIndex;
                return `<tr data-row-index="${rowIndex}" tabindex="0" role="button" aria-label="Inspect row ${rowIndex + 1}">${visibleColumns
                    .map((col) => {
                        const numericClass = state.numericCols.includes(col) ? " numeric-cell" : "";
                        return `<td class="${numericClass.trim()}">${escapeHtml(formatCellValue(row?.[col], col))}</td>`;
                    })
                    .join("")}</tr>`;
            }
        )
        .join("")}</tbody>`;

    container.innerHTML = `<table class="data-table">${thead}${tbody}</table>`;

    container.querySelectorAll("th[data-col]").forEach((th) => {
        const sortColumn = () => {
            const col = th.getAttribute("data-col");
            if (state.sortCol === col) {
                state.sortAsc = !state.sortAsc;
            } else {
                state.sortCol = col;
                state.sortAsc = true;
            }
            applyFilterAndSort();
        };
        th.addEventListener("click", sortColumn);
        th.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                sortColumn();
            }
        });
    });

    container.querySelectorAll("tr[data-row-index]").forEach((rowElement) => {
        const open = () => showRowDetails(
            state.filteredRows[Number(rowElement.dataset.rowIndex)],
            Number(rowElement.dataset.rowIndex) + 1,
            rowElement
        );
        rowElement.addEventListener("click", open);
        rowElement.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                open();
            }
        });
    });
}

function showRowDetails(row, rowNumber, rowElement) {
    if (!row) return;
    if (state.lastFocusedRow) state.lastFocusedRow.classList.remove("selected-row");
    state.lastFocusedRow = rowElement;
    rowElement.classList.add("selected-row");
    el("rowDetailTitle").textContent = `Row ${rowNumber} details`;
    const content = el("rowDetailContent");
    content.replaceChildren();

    state.columns.forEach((column) => {
        const item = document.createElement("div");
        const label = document.createElement("dt");
        label.textContent = column;
        const value = document.createElement("dd");
        const rawValue = row?.[column];
        value.textContent = rawValue === null || rawValue === undefined
            ? "—"
            : typeof rawValue === "object"
                ? JSON.stringify(rawValue, null, 2)
                : String(rawValue);
        item.append(label, value);
        content.append(item);
    });
    el("rowDetailOverlay").hidden = false;
    el("closeRowDetailBtn").focus();
}

function closeRowDetails() {
    el("rowDetailOverlay").hidden = true;
    if (state.lastFocusedRow?.isConnected) {
        state.lastFocusedRow.classList.remove("selected-row");
        state.lastFocusedRow.focus();
    }
    state.lastFocusedRow = null;
}

function renderCharts() {
    drawBarChart();
    drawLineChart();
}

function drawBarChart() {
    const canvas = el("barCanvas");
    const ctx = canvas.getContext("2d");
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    const catCol = el("catColSelect").value;
    if (!catCol || !state.filteredRows.length) return;

    const counts = new Map();
    state.filteredRows.forEach((r) => {
        const k = String(r?.[catCol] ?? "Unknown");
        counts.set(k, (counts.get(k) || 0) + 1);
    });

    const top = Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8);
    if (!top.length) return;

    const maxVal = Math.max(...top.map((t) => t[1]), 1);
    const padL = 40, padR = 20, padT = 24, padB = 46;
    const chartW = W - padL - padR;
    const chartH = H - padT - padB;
    const step = chartW / top.length;
    const barW = Math.min(48, step * 0.62);

    top.forEach(([label, val], i) => {
        const barH = (val / maxVal) * chartH;
        const x = padL + i * step + (step - barW) / 2;
        const y = padT + chartH - barH;

        ctx.fillStyle = "#8056dd";
        ctx.fillRect(x, y, barW, barH);

        ctx.fillStyle = "#514d63";
        ctx.font = "11px Segoe UI, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(String(val), x + barW / 2, y - 6);

        const shortLabel = label.length > 10 ? label.slice(0, 9) + "…" : label;
        ctx.fillStyle = "#8b8798";
        ctx.fillText(shortLabel, x + barW / 2, H - 18);
    });
}

function drawLineChart() {
    const canvas = el("lineCanvas");
    const ctx = canvas.getContext("2d");
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    const numCol = el("numColSelect").value;
    if (!numCol || !state.filteredRows.length) return;

    const values = state.filteredRows
        .map((r) => numericValue(r?.[numCol]))
        .filter((n) => n !== null)
        .slice(0, 60);

    if (values.length < 2) return;

    const minVal = Math.min(...values);
    const maxVal = Math.max(...values);
    const span = maxVal - minVal || 1;
    const padL = 48, padR = 20, padT = 24, padB = 30;
    const chartW = W - padL - padR;
    const chartH = H - padT - padB;

    ctx.strokeStyle = "#39a77c";
    ctx.lineWidth = 2;
    ctx.beginPath();

    values.forEach((v, idx) => {
        const x = padL + (idx / (values.length - 1)) * chartW;
        const y = padT + chartH - ((v - minVal) / span) * chartH;
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.fillStyle = "#8b8798";
    ctx.font = "11px Segoe UI, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(`Max: ${maxVal.toLocaleString()}`, padL, 16);
    ctx.fillText(`Min: ${minVal.toLocaleString()}`, padL + 140, 16);
}

function downloadFile(contents, mimeType, filename) {
    const blob = new Blob([contents], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.hidden = true;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
}

function exportFilteredCSV() {
    if (!state.filteredRows.length) return;
    const escapeCsv = (val) => `"${String(val ?? "").replace(/"/g, '""')}"`;
    const visibleColumns = state.columns.filter((column) => state.visibleColumns.includes(column));
    if (!visibleColumns.length) return;
    const lines = [
        visibleColumns.map(escapeCsv).join(","),
        ...state.filteredRows.map((r) => visibleColumns.map((c) => escapeCsv(r?.[c])).join(","))
    ];
    downloadFile(`\uFEFF${lines.join("\r\n")}`, "text/csv;charset=utf-8;", `corevista_dataset_${el("datasetId").value || "export"}.csv`);
}

function setTableauStatus(message, isError = false) {
    const status = el("tableauStatus");
    status.textContent = message;
    status.classList.toggle("error", isError);
}

function loadTableauView(event) {
    event.preventDefault();
    const input = el("tableauUrl");
    let url;
    try {
        url = new URL(input.value.trim());
    } catch {
        input.setAttribute("aria-invalid", "true");
        setTableauStatus("Enter a valid Tableau URL starting with http:// or https://.", true);
        input.focus();
        return;
    }

    if (!(["http:", "https:"].includes(url.protocol)) || !url.hostname || url.username || url.password) {
        input.setAttribute("aria-invalid", "true");
        setTableauStatus("Enter a valid Tableau URL starting with http:// or https://, without embedded credentials.", true);
        input.focus();
        return;
    }

    input.removeAttribute("aria-invalid");
    state.tableauUrl = url.href;
    el("tableauFrame").src = state.tableauUrl;
    el("tableauFrame").hidden = false;
    el("tableauPlaceholder").hidden = true;
    el("reloadTableauBtn").disabled = false;
    el("fullscreenTableauBtn").disabled = false;
    setTableauStatus("Loading Tableau view...");
}

async function toggleTableauFullscreen() {
    const view = el("tableauView");
    try {
        if (document.fullscreenElement === view) {
            await document.exitFullscreen();
        } else {
            await view.requestFullscreen();
        }
    } catch {
        setTableauStatus("Fullscreen is unavailable in this browser or page context.", true);
    }
}

function escapeHtml(str) {
    return str
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

el("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const username = el("username").value.trim();
    const password = el("password").value;
    const usernameError = el("usernameError");
    const passwordError = el("passwordError");
    const loginMessage = el("loginMessage");

    usernameError.textContent = username ? "" : "Enter your username or email.";
    passwordError.textContent = password ? "" : "Enter your password.";
    el("username").setAttribute("aria-invalid", String(!username));
    el("password").setAttribute("aria-invalid", String(!password));
    loginMessage.textContent = "";
    loginMessage.classList.remove("visible");
    if (!username || !password) return;

    const button = el("loginButton");
    button.disabled = true;
    el("loginButtonText").textContent = "Signing in...";
    button.classList.add("is-loading");
    try {
        await login(username, password);
        el("loginScreen").hidden = true;
        el("dashboardShell").hidden = false;
        document.title = "Corevista | Dataset & Operations Explorer";
        openRouteFromLocation();
        await refreshDatasets();
    } catch (err) {
        loginMessage.textContent = err instanceof TypeError
            ? "Could not connect to Corevista. Check that the server is running and try again."
            : err.message;
        loginMessage.classList.add("visible");
    } finally {
        button.disabled = false;
        el("loginButtonText").textContent = "Log In";
        button.classList.remove("is-loading");
    }
});

el("passwordToggle").addEventListener("click", () => {
    const password = el("password");
    const showing = password.type === "password";
    password.type = showing ? "text" : "password";
    el("passwordToggle").textContent = showing ? "Hide" : "Show";
    el("passwordToggle").setAttribute("aria-label", showing ? "Hide password" : "Show password");
    el("passwordToggle").setAttribute("aria-pressed", String(showing));
});

el("openLoginBtn").addEventListener("click", () => {
    window.location.assign("/login");
});
el("dismissLoginBtn").addEventListener("click", () => {
    el("loginScreen").hidden = true;
});

["username", "password"].forEach((id) => {
    el(id).addEventListener("input", () => {
        const error = el(`${id}Error`);
        if (el(id).value.trim()) {
            error.textContent = "";
            el(id).setAttribute("aria-invalid", "false");
        }
    });
});

function logoutUser(message = "") {
    localStorage.removeItem("cv_jwt");
    localStorage.removeItem("cv_username");
    localStorage.removeItem("cv_role");
    localStorage.removeItem("cv_email");
    state.token = "";
    state.username = "";
    state.role = "";
    state.email = "";
    state.authValid = null;
    state.datasets = [];
    state.refreshPending = false;
    state.reports = [];
    state.reportsStorageMode = "remote";
    state.marketMode = "baseline";
    state.marketFactors = Object.fromEntries(MARKET_FACTOR_KEYS.map((key) => [key, 0]));
    renderMarketControls();
    if (state.syncTimer) clearInterval(state.syncTimer);
    state.syncTimer = null;
    el("syncBtn").textContent = "Auto-Sync: OFF";
    el("syncBtn").classList.remove("active-sync");
    if (!el("rowDetailOverlay").hidden) closeRowDetails();
    renderDatasetOptions("");
    renderDatasetHistory();
    updateAuthUI();
    clearDashboard("Workspace ready. Sign in only to access protected datasets.");
    setStatus(message
        ? "Dataset session ended. Sign in to resume protected dataset access; local tools remain available."
        : "Signed out. Local warehouse and driver tools remain available.");
    el("dashboardShell").hidden = false;
    el("loginScreen").hidden = true;
    document.title = "Corevista | Dataset & Operations Explorer";
    el("password").value = "";
    el("loginMessage").textContent = "";
    el("loginMessage").classList.remove("visible");
    window.location.assign("/login");
}

el("logoutBtn").addEventListener("click", logoutUser);
el("profileLogoutBtn").addEventListener("click", logoutUser);

el("uploadForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    await uploadDataset();
});
el("datasetFile").addEventListener("change", () => {
    const file = el("datasetFile").files[0];
    el("selectedFileName").textContent = file
        ? `${file.name} · ${(file.size / (1024 * 1024)).toFixed(2)} MB`
        : "No file selected";
});
el("uploadDatasetPromptBtn").addEventListener("click", navigateToDatasets);
el("manageDatasetsBtn").addEventListener("click", navigateToDatasets);
el("openDashboardBtn").addEventListener("click", () => navigateToDashboard("dashboardHome"));
el("openExplorerBtn").addEventListener("click", () => {
    if (el("datasetId").value) {
        navigateToExplorer();
    } else {
        setDatasetSwitchMessage("Select or load a dataset before opening the Data Explorer.", true);
    }
});
el("profileCheckBtn").addEventListener("click", loadProfileDetails);
el("profileDatasetButton").addEventListener("click", navigateToDatasets);
el("reportForm").addEventListener("submit", createReport);
el("reportsSearchInput").addEventListener("input", renderReportsList);
el("reportDatasetSelect").addEventListener("change", async () => {
    const datasetId = el("reportDatasetSelect").value;
    if (datasetId && String(el("datasetId").value) !== datasetId) {
        const loaded = await loadDatasetById(datasetId);
        if (!loaded) setReportFormStatus(`Could not load Dataset #${datasetId}.`, true);
    }
});
el("historyDatasetSelect").addEventListener("change", () => {
    el("datasetIdInput").value = el("historyDatasetSelect").value;
});
el("loadHistoryDatasetBtn").addEventListener("click", () => {
    loadDatasetById(el("historyDatasetSelect").value, "explorer");
});
el("loadDatasetIdBtn").addEventListener("click", () => {
    loadDatasetById(el("datasetIdInput").value, "explorer");
});
el("datasetIdInput").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
        event.preventDefault();
        loadDatasetById(el("datasetIdInput").value, "explorer");
    }
});
el("datasetId").addEventListener("change", () => {
    state.activeDatasetName = "";
    updateDatasetSummary();
    fetchDatasetRows();
});
el("refreshBtn").addEventListener("click", fetchDatasetRows);
el("refreshOverallSummaryBtn").addEventListener("click", async () => {
    updateOverallSummary();
    await refreshOverallAnomalyInsight(true);
});
el("assistantQuestionForm").addEventListener("submit", (event) => {
    event.preventDefault();
    void askDatasetAssistant(el("assistantQuestion").value);
});
document.querySelectorAll("[data-assistant-prompt]").forEach((button) => {
    button.addEventListener("click", () => {
        void askDatasetAssistant(button.dataset.assistantPrompt || "");
    });
});
el("assistantConversation").addEventListener("click", (event) => {
    const button = event.target.closest("[data-assistant-action]");
    if (button) void runAssistantAction(button.dataset.assistantAction);
});
el("syncTodayDataBtn").addEventListener("click", syncTodaysData);
document.querySelectorAll("[data-market-date]").forEach((input) => {
    input.addEventListener("change", () => {
        state.marketDate = input.value;
        renderMarketControls();
        void applyMarketMode();
    });
});
document.querySelectorAll("[data-market-mode]").forEach((select) => {
    select.addEventListener("change", () => {
        state.marketMode = select.value;
        if (state.marketMode === "baseline") {
            state.marketFactors = Object.fromEntries(MARKET_FACTOR_KEYS.map((key) => [key, 0]));
        }
        renderMarketControls();
        void applyMarketMode();
    });
});
document.querySelectorAll("[data-market-factor]").forEach((input) => {
    input.addEventListener("input", () => {
        state.marketMode = "custom";
        state.marketFactors[input.dataset.marketFactor] = Number(input.value);
        renderMarketControls();
        setMarketStatus("Updating custom market simulation…");
        if (state.marketDebounceTimer) clearTimeout(state.marketDebounceTimer);
        state.marketDebounceTimer = setTimeout(() => {
            void applyMarketMode();
        }, 180);
    });
});
document.querySelectorAll("[data-market-step]").forEach((button) => {
    button.addEventListener("click", () => {
        const selectedDate = state.marketDate || new Date().toISOString().slice(0, 10);
        const updated = new Date(`${selectedDate}T12:00:00Z`);
        updated.setUTCDate(updated.getUTCDate() + Number(button.dataset.marketStep));
        state.marketDate = updated.toISOString().slice(0, 10);
        renderMarketControls();
        void applyMarketMode();
    });
});
document.querySelectorAll("[data-market-preset]").forEach((button) => {
    button.addEventListener("click", () => {
        const preset = button.dataset.marketPreset;
        state.marketFactors = Object.fromEntries(MARKET_FACTOR_KEYS.map((key) => [key, 0]));
        if (preset === "freight") state.marketFactors.freightDeltaPct = 6;
        if (preset === "bag") state.marketFactors.bagPriceDeltaPct = 4;
        if (preset === "kiln") state.marketFactors.mfgCostDeltaPct = 5;
        if (preset === "monsoon") state.marketFactors.demandDeltaPct = -8;
        state.marketMode = preset === "baseline" ? "baseline" : "custom";
        renderMarketControls();
        void applyMarketMode();
    });
});
document.querySelectorAll(".market-save-button").forEach((button) => {
    button.addEventListener("click", saveMarketSnapshot);
});
document.querySelectorAll("[data-market-retry]").forEach((button) => {
    button.addEventListener("click", () => {
        setMarketStatus("Refreshing baseline rows and market output…");
        void fetchDatasetRows();
    });
});
document.querySelectorAll("[data-market-open-datasets]").forEach((button) => {
    button.addEventListener("click", navigateToDatasets);
});
document.querySelectorAll("[data-import-market-rates]").forEach((button) => {
    button.addEventListener("click", () => el("marketRatesFile").click());
});
document.querySelectorAll("[data-reset-market-rates]").forEach((button) => {
    button.addEventListener("click", resetMarketRates);
});
el("marketRatesFile").addEventListener("change", importMarketRates);
document.querySelectorAll("[data-download-market-sample]").forEach((link) => {
    link.addEventListener("click", downloadMarketRateSample);
});
el("searchInput").addEventListener("input", applyFilterAndSort);
el("clearExplorerFiltersBtn").addEventListener("click", clearExplorerFilters);
el("columnFilter").addEventListener("change", () => {
    updateSearchPlaceholder();
    applyFilterAndSort();
});
el("selectAllColumnsBtn").addEventListener("click", () => {
    state.visibleColumns = [...state.columns];
    renderColumnPicker();
    renderTable();
    el("exportCsvBtn").disabled = !state.filteredRows.length || !state.visibleColumns.length;
});
el("clearVisibleColumnsBtn").addEventListener("click", () => {
    state.visibleColumns = [];
    renderColumnPicker();
    renderTable();
    el("exportCsvBtn").disabled = true;
});
document.addEventListener("click", (event) => {
    if (!el("columnPicker").contains(event.target)) el("columnPicker").open = false;
});
el("catColSelect").addEventListener("change", () => { updateKPIs(); drawBarChart(); });
el("numColSelect").addEventListener("change", () => { updateKPIs(); drawLineChart(); });
el("exportCsvBtn").addEventListener("click", exportFilteredCSV);
el("explorerRefreshBtn").addEventListener("click", fetchDatasetRows);
el("pageSizeSelect").addEventListener("change", () => {
    state.pageSize = Number(el("pageSizeSelect").value) || 25;
    state.currentPage = 1;
    renderTable();
});
el("previousPageBtn").addEventListener("click", () => {
    if (state.currentPage <= 1) return;
    state.currentPage--;
    renderTable();
});
el("nextPageBtn").addEventListener("click", () => {
    const pageCount = Math.ceil(state.filteredRows.length / state.pageSize);
    if (state.currentPage >= pageCount) return;
    state.currentPage++;
    renderTable();
});
el("closeRowDetailBtn").addEventListener("click", closeRowDetails);
el("rowDetailOverlay").addEventListener("click", (event) => {
    if (event.target === el("rowDetailOverlay")) closeRowDetails();
});
document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (el("columnPicker").open) {
        el("columnPicker").open = false;
        el("columnPickerSummary").focus();
    } else if (!el("rowDetailOverlay").hidden) {
        closeRowDetails();
    }
});
el("tableauForm").addEventListener("submit", loadTableauView);
el("purchaseBillsFilterForm").addEventListener("submit", (event) => {
    event.preventDefault();
    void loadPurchaseBills(el("purchaseBillsSearch").value);
});
el("purchaseBillUploadForm").addEventListener("submit", uploadPurchaseBill);
el("purchaseBillsRows").addEventListener("click", (event) => {
    const button = event.target.closest("[data-bill-action]");
    if (!button) return;
    if (button.dataset.billAction === "view") void openPurchaseBill(button.dataset.billId);
    else if (button.dataset.billAction === "download") void downloadPurchaseBill(button.dataset.billId);
    else if (button.dataset.billAction === "delete") void deletePurchaseBill(button.dataset.billId);
});
el("closePurchaseBillDialog").addEventListener("click", () => el("purchaseBillDialog").close());
el("purchaseBillDialog").addEventListener("close", () => {
    state.purchaseBillFileRequestId++;
    clearPurchaseBillPreview();
});
el("purchaseBillDialog").addEventListener("click", (event) => {
    if (event.target === el("purchaseBillDialog")) el("purchaseBillDialog").close();
});
el("reloadTableauBtn").addEventListener("click", () => {
    if (!state.tableauUrl) return;
    el("tableauFrame").src = state.tableauUrl;
    setTableauStatus("Reloading Tableau view...");
});
el("fullscreenTableauBtn").addEventListener("click", toggleTableauFullscreen);
document.querySelectorAll(".sidebar-link").forEach((link) => {
    link.addEventListener("click", (event) => {
        event.preventDefault();
        if (link.dataset.view === "datasets") {
            navigateToDatasets();
        } else if (link.dataset.view === "analytics") {
            navigateToDashboard("analyticsSection");
        } else if (link.dataset.view === "analytics-studio") {
            window.location.assign("/analytics");
        } else if (link.dataset.view === "market-studio") {
            navigateToDashboard("marketStudioSection");
        } else if (link.dataset.view === "warehouse-drivers") {
            navigateToWarehouseDrivers();
        } else if (link.dataset.view === "tableau") {
            navigateToDashboard("tableauSection");
        } else if (link.dataset.view === "overall-summary") {
            navigateToDashboard("overallSummarySection");
        } else if (link.dataset.view === "explorer") {
            navigateToExplorer();
        } else if (link.dataset.view === "reports") {
            navigateToReports();
        } else if (link.dataset.view === "purchase-bills") {
            navigateToPurchaseBills();
        } else if (link.dataset.view === "profile") {
            navigateToProfile();
        } else if (link.dataset.view === "user-management") {
            window.location.assign("/admin/users");
        } else {
            navigateToDashboard("dashboardHome");
        }
    });
});
el("tableauFrame").addEventListener("load", () => {
    if (state.tableauUrl) {
        setTableauStatus("The embed request finished. If the view is blank, check Tableau embedding permissions and viewer access.");
    }
});
document.addEventListener("fullscreenchange", () => {
    const fullscreen = document.fullscreenElement === el("tableauView");
    const button = el("fullscreenTableauBtn");
    button.textContent = fullscreen ? "Exit Fullscreen" : "Fullscreen";
    button.setAttribute("aria-pressed", String(fullscreen));
});

el("syncBtn").addEventListener("click", () => {
    const btn = el("syncBtn");
    if (state.syncTimer) {
        clearInterval(state.syncTimer);
        state.syncTimer = null;
        btn.textContent = "Auto-Sync: OFF";
        btn.classList.remove("active-sync");
    } else {
        state.syncTimer = setInterval(fetchDatasetRows, 5000);
        btn.textContent = "Auto-Sync: ON (5s)";
        btn.classList.add("active-sync");
    }
});

updateAuthUI();
renderMarketControls();
clearDashboard("Workspace ready. Sign in only to access protected datasets.");
renderDatasetHistory();
if (state.token) {
    el("loginScreen").hidden = true;
    el("dashboardShell").hidden = false;
    document.title = "Corevista | Dataset & Operations Explorer";
    openRouteFromLocation();
    refreshDatasets();
} else {
    el("loginScreen").hidden = true;
    el("dashboardShell").hidden = false;
    document.title = "Corevista | Dataset & Operations Explorer";
    openRouteFromLocation();
}