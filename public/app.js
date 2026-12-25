(() => {
  const STALE_MS = 6 * 60 * 1000;
  const REFRESH_INTERVAL_MS = 60 * 1000;
  const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
  const LANG_STORAGE_KEY = "isitdown_lang";

  let localesMeta = [];
  let currentLang = "id";
  let dict = {};
  let activeDetailTargetId = null;
  let lastHistoryPoints = [];
  let refreshTimer = null;
  let currentTargets = [];
  let currentIncidents = [];
  let lastGeneratedAt = Date.now();
  let isFirstRender = true;
  let lastStatusById = new Map();
  let lastSummary = { up: null, down: null, total: null };
  let lastResizeWidth = 0;

  const elLastRefresh = document.getElementById("last-refresh");
  const elStaleBanner = document.getElementById("stale-banner");
  const elActionFeedback = document.getElementById("action-feedback");
  const elSummaryUp = document.getElementById("summary-up");
  const elSummaryDown = document.getElementById("summary-down");
  const elSummaryTotal = document.getElementById("summary-total");
  const elTargetCards = document.getElementById("target-cards");
  const elIncidentsBody = document.getElementById("incidents-body");
  const elRefreshBar = document.getElementById("refresh-bar");
  const elLangSelect = document.getElementById("lang-select");
  const elRefreshLabel = document.getElementById("refresh-label");

  const btnCheck = document.getElementById("btn-check");
  const btnTestAlert = document.getElementById("btn-test-alert");
  const btnToggleSettings = document.getElementById("btn-toggle-settings");

  const elDetailDialog = document.getElementById("detail-dialog");
  const btnCloseDetail = document.getElementById("btn-close-detail");
  const elDetailTitle = document.getElementById("detail-title");
  const elDetailUrl = document.getElementById("detail-url");
  const elDetailStats = document.getElementById("detail-stats");
  const elDetailError = document.getElementById("detail-error");
  const elChartContainer = document.getElementById("chart-container");
  const elDetailIncCount = document.getElementById("detail-inc-count");
  const elDetailIncidents = document.getElementById("detail-incidents");

  const elSettingsDialog = document.getElementById("settings-dialog");
  const btnCloseSettings = document.getElementById("btn-close-settings");
  const btnShowAddForm = document.getElementById("btn-show-add-form");
  const btnCancelTargetForm = document.getElementById("btn-cancel-target-form");
  const elTargetFormWrap = document.getElementById("target-form-wrap");
  const elTargetEditorForm = document.getElementById("target-editor-form");
  const elTargetEditorTitle = document.getElementById("target-editor-title");
  const btnSubmitTarget = document.getElementById("btn-submit-target");
  const elSettingsList = document.getElementById("settings-target-list");
  const inputNewName = document.getElementById("new-name");
  const inputNewUrl = document.getElementById("new-url");
  const inputNewStatus = document.getElementById("new-status");
  const inputNewKeyword = document.getElementById("new-keyword");
  const inputNewEnabled = document.getElementById("new-enabled");
  const elTgStatusBox = document.getElementById("tg-status-box");
  const elTgRecipientsList = document.getElementById("tg-recipients-list");
  const inputTgToken = document.getElementById("tg-token-input");
  const btnTgDetect = document.getElementById("btn-tg-detect");
  const elTgError = document.getElementById("tg-error");
  const elTgCandidates = document.getElementById("tg-candidates");

  let editingTargetId = null;

  const elConfirmDialog = document.getElementById("confirm-dialog");
  const elConfirmTitle = document.getElementById("confirm-title");
  const elConfirmText = document.getElementById("confirm-text");

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function formatWibFull(epochMs) {
    if (epochMs === null || epochMs === undefined) return "-";
    const d = new Date(epochMs + WIB_OFFSET_MS);
    return (
      d.getUTCFullYear() +
      "-" +
      pad2(d.getUTCMonth() + 1) +
      "-" +
      pad2(d.getUTCDate()) +
      " " +
      pad2(d.getUTCHours()) +
      ":" +
      pad2(d.getUTCMinutes()) +
      ":" +
      pad2(d.getUTCSeconds()) +
      " WIB"
    );
  }

  function formatWibTimeOnly(epochMs) {
    if (epochMs === null || epochMs === undefined) return "-";
    const d = new Date(epochMs + WIB_OFFSET_MS);
    return (
      pad2(d.getUTCHours()) +
      ":" +
      pad2(d.getUTCMinutes()) +
      ":" +
      pad2(d.getUTCSeconds()) +
      " WIB"
    );
  }

  function formatShortTime(epochMs) {
    const d = new Date(epochMs + WIB_OFFSET_MS);
    return pad2(d.getUTCHours()) + ":" + pad2(d.getUTCMinutes());
  }

  function t(key, vars) {
    let val = dict[key];
    if (typeof val !== "string") {
      return key;
    }
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        val = val.replaceAll("{" + k + "}", String(v));
      }
    }
    return val;
  }

  function applyStaticTranslations() {
    for (const el of document.querySelectorAll("[data-i18n]")) {
      const key = el.getAttribute("data-i18n");
      if (dict[key]) {
        el.textContent = dict[key];
      }
    }
    for (const el of document.querySelectorAll("[data-i18n-placeholder]")) {
      const key = el.getAttribute("data-i18n-placeholder");
      if (dict[key]) {
        el.setAttribute("placeholder", dict[key]);
      }
    }
    if (elRefreshLabel && dict.autoRefresh) {
      elRefreshLabel.textContent = dict.autoRefresh;
    }
  }

  async function loadLocale(code) {
    const meta = localesMeta.find((m) => m.code === code) || localesMeta[0];
    if (!meta) return;
    try {
      const res = await fetch("/locales/" + encodeURIComponent(meta.code) + ".json", {
        cache: "no-store",
      });
      if (!res.ok) return;
      dict = await res.json();
      currentLang = meta.code;
      document.documentElement.lang = meta.code;
      document.documentElement.dir = meta.dir || "ltr";
      try {
        localStorage.setItem(LANG_STORAGE_KEY, meta.code);
      } catch {
        // Ignore storage errors in private mode
      }
      if (elLangSelect) {
        elLangSelect.value = meta.code;
      }
      applyStaticTranslations();
      if (currentTargets.length > 0 || currentIncidents.length > 0) {
        renderIncidents({ incidents: currentIncidents, generatedAt: lastGeneratedAt });
        renderStatus({ targets: currentTargets, generatedAt: lastGeneratedAt });
        if (elDetailDialog.open && activeDetailTargetId) {
          const activeTarget = currentTargets.find((item) => item.id === activeDetailTargetId);
          if (activeTarget) {
            renderDetailModalContent(activeTarget);
            renderChart(activeDetailTargetId, lastHistoryPoints, false);
          }
        }
      }
      if (elSettingsDialog.open) {
        renderSettingsTargets(currentTargets);
        loadTelegramStatus();
      }
    } catch {
      // Keep previous dictionary on failure
    }
  }

  async function initI18n() {
    try {
      const res = await fetch("/locales/index.json", { cache: "no-store" });
      if (!res.ok) return;
      localesMeta = await res.json();
      if (elLangSelect) {
        clearNode(elLangSelect);
        for (const meta of localesMeta) {
          const opt = document.createElement("option");
          opt.value = meta.code;
          opt.textContent = meta.label;
          elLangSelect.appendChild(opt);
        }
        elLangSelect.addEventListener("change", () => {
          const nextLang = elLangSelect.value;
          loadLocale(nextLang);
          fetch("/api/telegram/lang", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ lang: nextLang }),
          }).catch(() => {});
        });
      }
      let saved = null;
      try {
        saved = localStorage.getItem(LANG_STORAGE_KEY);
      } catch {
        saved = null;
      }
      const navLang = (navigator.language || "").slice(0, 2).toLowerCase();
      const initial =
        (saved && localesMeta.some((m) => m.code === saved) && saved) ||
        (localesMeta.some((m) => m.code === navLang) && navLang) ||
        "en";
      await loadLocale(initial);
    } catch {
      // Fall back to embedded Indonesian text in HTML
    }
  }

  function formatDuration(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const days = Math.floor(totalSec / 86400);
    const hours = Math.floor((totalSec % 86400) / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const uD = dict.unitDay || "hr";
    const uH = dict.unitHour || "j";
    const uM = dict.unitMin || "mnt";
    const uS = dict.unitSec || "dtk";
    if (days > 0) return days + " " + uD + " " + hours + " " + uH + " " + mins + " " + uM;
    if (hours > 0) return hours + " " + uH + " " + mins + " " + uM;
    if (mins > 0) return mins + " " + uM + " " + secs + " " + uS;
    return secs + " " + uS;
  }

  function formatPct(value) {
    if (value === null || value === undefined) return "-";
    return value.toFixed(2) + "%";
  }

  function getLastDownTime(target) {
    if (target.status === "DOWN" && target.since !== null) {
      return target.since;
    }
    const found = currentIncidents.find((inc) => inc.targetId === target.id);
    return found ? found.startedAt : null;
  }

  const HTTP_HINTS = {
    301: "pindah permanen / redirect",
    302: "redirect ke halaman lain (mis. login)",
    303: "redirect ke halaman lain",
    307: "redirect sementara",
    308: "redirect permanen",
    400: "permintaan tidak valid",
    401: "UP — server hidup, hanya butuh login",
    403: "akses ditolak / terblokir firewall",
    404: "halaman/endpoint tidak ditemukan",
    405: "metode GET tidak diizinkan",
    408: "server terlalu lama merespons",
    429: "terlalu banyak permintaan (rate limit)",
    500: "error internal di aplikasi server",
    501: "fitur belum didukung server",
    502: "gateway gagal terhubung ke server asal",
    503: "server sedang sibuk / maintenance",
    504: "gateway timeout menunggu server asal",
    520: "Cloudflare menerima balasan tidak dikenal dari server",
    521: "server asal mati / menolak koneksi (Web server down)",
    522: "koneksi dari Cloudflare ke server timeout",
    523: "server asal tidak dapat dijangkau (unreachable)",
    524: "server asal terlalu lama membalas (timeout)",
    525: "SSL handshake gagal antara Cloudflare & server",
    526: "sertifikat SSL server asal tidak valid",
    530: "origin/tunnel Cloudflare mati atau DNS origin bermasalah",
  };

  function explainErrorText(raw) {
    if (!raw) return "-";
    const s = String(raw);
    const localeHints = dict.httpHints || {};
    const m = s.match(/\bHTTP\s+(\d{3})\b/i);
    if (m) {
      const code = Number(m[1]);
      const hint = localeHints[String(code)] || HTTP_HINTS[code];
      if (hint) {
        return "HTTP " + code + " (" + hint + ")";
      }
      if (s.includes("(")) return s;
      if (code >= 300 && code < 400) return s + " (redirect)";
      if (code >= 400 && code < 500) return s + " (client error)";
      if (code >= 500 && code < 600) return s + " (server error)";
    }
    if (s.includes("(")) return s;
    if (/^Timeout after/i.test(s)) return s;
    return s;
  }

  function translateError(msg) {
    if (!msg) return "Terjadi kesalahan. Periksa kembali data yang diisi.";
    const s = String(msg);
    if (/Duplicate target id/i.test(s)) return "ID server sudah terdaftar. Gunakan nama lain.";
    if (/between 1 and 10/i.test(s)) return "Jumlah target harus antara 1 sampai 10 server.";
    if (/name must not be empty/i.test(s)) return "Nama server tidak boleh kosong.";
    if (/invalid URL/i.test(s)) return "Format URL tidak valid. Contoh: https://api.domain.com/health";
    if (/http or https/i.test(s)) return "URL harus diawali http:// atau https://.";
    if (/hostname, not an IP/i.test(s)) return "URL harus memakai nama domain (hostname), bukan alamat IP.";
    if (/expectedStatus/i.test(s)) return "Status HTTP harus berupa angka bulat antara 100 dan 599.";
    if (/Invalid or missing Origin/i.test(s)) return "Permintaan ditolak (Origin tidak valid).";
    if (/Telegram secrets/i.test(s)) return "Secret Telegram (TG_BOT_TOKEN / TG_CHAT_ID) belum dikonfigurasi.";
    return s;
  }

  function clearNode(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function makeEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function makeSvgEl(tag, attrs) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v));
    }
    return el;
  }

  function retriggerClass(el, className) {
    el.classList.remove(className);
    void el.offsetWidth;
    el.classList.add(className);
  }

  function showFeedback(text, isError = false) {
    elActionFeedback.textContent = (isError ? "[!] " : "") + text;
    elActionFeedback.classList.toggle("is-error", isError);
    elActionFeedback.classList.remove("hidden");
    retriggerClass(elActionFeedback, "flash");
  }

  function setButtonBusy(btn, busy, busyLabel, idleLabel) {
    const labelEl = btn.querySelector(".btn-label");
    btn.disabled = busy;
    btn.setAttribute("aria-busy", busy ? "true" : "false");
    if (labelEl) {
      labelEl.textContent = busy ? busyLabel : idleLabel;
    }
  }

  function updateCounter(el, key, value) {
    const prev = lastSummary[key];
    el.textContent = String(value);
    if (prev !== null && prev !== value) {
      retriggerClass(el, "tick");
    }
    lastSummary[key] = value;
  }

  function restartCountdown() {
    elRefreshBar.style.setProperty("--refresh-ms", REFRESH_INTERVAL_MS + "ms");
    elRefreshBar.classList.remove("running", "paused");
    void elRefreshBar.offsetWidth;
    if (!document.hidden) {
      elRefreshBar.classList.add("running");
    }
  }

  function pauseCountdown() {
    elRefreshBar.classList.add("paused");
  }

  function wireBackdropClose(dialog) {
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) {
        dialog.close();
      }
    });
  }

  function clearFormErrors(form) {
    const errEl = form.querySelector(".form-error");
    if (errEl) {
      errEl.textContent = "";
      errEl.classList.add("hidden");
    }
    for (const input of form.querySelectorAll("[aria-invalid='true']")) {
      input.removeAttribute("aria-invalid");
    }
  }

  function showFormError(form, message, fieldEl) {
    const errEl = form.querySelector(".form-error");
    if (errEl) {
      errEl.textContent = message;
      errEl.classList.remove("hidden");
    }
    if (fieldEl) {
      fieldEl.setAttribute("aria-invalid", "true");
      fieldEl.focus();
    }
  }

  function validateTargetForm(nameInput, urlInput, statusInput, form) {
    const name = nameInput.value.trim();
    const urlStr = urlInput.value.trim();
    const statusStr = statusInput.value.trim();

    if (!name) {
      showFormError(form, "Nama server wajib diisi.", nameInput);
      return null;
    }

    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      showFormError(form, "Format URL tidak valid. Contoh: https://api.domain.com/health", urlInput);
      return null;
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      showFormError(form, "URL harus diawali http:// atau https://.", urlInput);
      return null;
    }

    const host = parsed.hostname.replace(/^\[|\]$/g, "");
    const isIpv4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(host);
    if (!host || host.includes(":") || isIpv4) {
      showFormError(form, "URL harus memakai hostname/domain, bukan alamat IP langsung.", urlInput);
      return null;
    }

    let expectedStatus;
    if (statusStr !== "") {
      const n = Number(statusStr);
      if (!Number.isInteger(n) || n < 100 || n > 599) {
        showFormError(form, "Status HTTP harus angka bulat antara 100 dan 599.", statusInput);
        return null;
      }
      expectedStatus = n;
    }

    return { name, url: urlStr, expectedStatus };
  }

  function renderStatus(data) {
    const targets = data.targets || [];
    const nowMs = data.generatedAt || Date.now();
    currentTargets = targets;
    lastGeneratedAt = nowMs;

    const enabled = targets.filter((t) => t.enabled);
    const upCount = enabled.filter((t) => t.status === "UP").length;
    const downCount = enabled.filter((t) => t.status === "DOWN").length;

    updateCounter(elSummaryUp, "up", upCount);
    updateCounter(elSummaryDown, "down", downCount);
    updateCounter(elSummaryTotal, "total", enabled.length);
    elLastRefresh.textContent = (dict.updatedPrefix || "DIPERBARUI:") + " " + formatWibFull(nowMs);

    const hasStale = enabled.some(
      (t) => t.lastChecked !== null && nowMs - t.lastChecked > STALE_MS,
    );
    elStaleBanner.classList.toggle("hidden", !hasStale);

    // 4 servers -> 2 columns; otherwise 3 columns (desktop)
    elTargetCards.classList.toggle("cols-2", targets.length === 4 || targets.length === 2);

    clearNode(elTargetCards);

    if (targets.length === 0) {
      const empty = makeEl("div", "target-card");
      empty.appendChild(makeEl("p", "muted", "Belum ada target. Klik [=] PENGATURAN."));
      elTargetCards.appendChild(empty);
      return;
    }

    targets.forEach((t, idx) => {
      const prevStatus = lastStatusById.get(t.id);
      const changedClass =
        prevStatus && prevStatus !== t.status && t.enabled
          ? t.status === "DOWN"
            ? " changed-down"
            : t.status === "UP"
              ? " changed-up"
              : ""
          : "";
      lastStatusById.set(t.id, t.status);

      const card = makeEl("button", "target-card" + changedClass);
      card.type = "button";
      card.style.setProperty("--i", String(Math.min(idx, 8)));
      card.addEventListener("click", () => openDetailModal(t.id));

      const top = makeEl("div", "card-top");
      top.appendChild(makeEl("span", "card-name", t.name));

      const statusText = !t.enabled ? (dict.statusDisabled || "NONAKTIF") : t.status;
      const badgeClass =
        !t.enabled || t.status === "UNKNOWN"
          ? "badge badge-unknown"
          : t.status === "UP"
            ? "badge badge-up"
            : "badge badge-down";
      top.appendChild(makeEl("span", badgeClass, statusText));
      card.appendChild(top);

      // Compact card: only last down time and ping
      const meta = makeEl("dl", "card-compact-meta");
      const lastDown = getLastDownTime(t);

      const mDown = makeEl("div");
      mDown.appendChild(makeEl("dt", "meta-label", dict.labelLastDown || "Down terakhir"));
      const downVal = makeEl("dd", "", lastDown !== null ? formatWibTimeOnly(lastDown) : "-");
      if (lastDown !== null) {
        downVal.title = formatWibFull(lastDown);
      }
      mDown.appendChild(downVal);

      const mPing = makeEl("div", "card-ping");
      mPing.appendChild(makeEl("dt", "meta-label", dict.labelPing || "Ping"));
      mPing.appendChild(makeEl("dd", "", t.latencyMs !== null ? t.latencyMs + " ms" : "-"));

      meta.appendChild(mDown);
      meta.appendChild(mPing);
      card.appendChild(meta);

      elTargetCards.appendChild(card);
    });
  }

  function renderDetailModalContent(target) {
    elDetailTitle.textContent = target.name;
    elDetailUrl.textContent = target.url;

    clearNode(elDetailStats);
    const statItems = [
      [dict.labelStatus || "Status", !target.enabled ? (dict.statusDisabled || "NONAKTIF") : target.status],
      [dict.labelPing || "Ping", target.latencyMs !== null ? target.latencyMs + " ms" : "-"],
      [dict.labelLastChecked || "Terakhir dicek", formatWibTimeOnly(target.lastChecked)],
      [dict.labelUptime24h || "Uptime 24 jam", formatPct(target.uptime24h)],
      [dict.labelUptime7d || "Uptime 7 hari", formatPct(target.uptime7d)],
      [
        dict.labelLastDown || "Down terakhir",
        (() => {
          const d = getLastDownTime(target);
          return d !== null ? formatWibTimeOnly(d) : "-";
        })(),
      ],
    ];
    for (const [label, value] of statItems) {
      const cell = makeEl("div", "detail-stat-cell");
      cell.appendChild(makeEl("span", "meta-label", label));
      cell.appendChild(makeEl("div", "detail-stat-val", value));
      elDetailStats.appendChild(cell);
    }

    if (target.lastError) {
      const isUpNote = target.status === "UP" && /HTTP 401/i.test(target.lastError);
      const displayText = explainErrorText(target.lastError);
      elDetailError.textContent =
        (isUpNote ? dict.labelNote || "[i] CATATAN: " : dict.labelError || "[!] ERROR: ") +
        displayText;
      elDetailError.classList.toggle("card-note", isUpNote);
      elDetailError.classList.remove("hidden");
    } else {
      elDetailError.classList.remove("card-note");
      elDetailError.classList.add("hidden");
    }

    const incForTarget = currentIncidents.filter((inc) => inc.targetId === target.id).slice(0, 10);
    elDetailIncCount.textContent = String(incForTarget.length);
    clearNode(elDetailIncidents);

    if (incForTarget.length === 0) {
      const empty = makeEl("div", "detail-inc-empty");
      empty.appendChild(makeEl("p", "muted", "Belum ada insiden untuk server ini."));
      elDetailIncidents.appendChild(empty);
    } else {
      for (const inc of incForTarget) {
        const row = makeEl("div", "detail-inc-row");
        const isOngoing = inc.endedAt === null;
        const durMs = (isOngoing ? lastGeneratedAt : inc.endedAt) - inc.startedAt;
        row.appendChild(makeEl("span", "", formatWibFull(inc.startedAt)));
        row.appendChild(
          makeEl(
            "span",
            isOngoing ? "cell-ongoing" : "",
            isOngoing ? "Berlangsung (" + formatDuration(durMs) + ")" : formatDuration(durMs),
          ),
        );
        row.appendChild(makeEl("span", "", explainErrorText(inc.error)));
        elDetailIncidents.appendChild(row);
      }
    }
  }

  async function openDetailModal(targetId) {
    const target = currentTargets.find((t) => t.id === targetId);
    if (!target) return;

    activeDetailTargetId = targetId;
    lastHistoryPoints = [];
    renderDetailModalContent(target);
    clearNode(elChartContainer);
    elChartContainer.appendChild(makeEl("p", "muted", "MEMUAT GRAFIK…"));

    if (typeof elDetailDialog.showModal === "function") {
      if (!elDetailDialog.open) {
        elDetailDialog.showModal();
      }
    }

    // Load history after modal opens so clientWidth is accurate
    await loadHistory(targetId, true);
  }

  function renderChart(targetId, points, animate) {
    clearNode(elChartContainer);

    if (!points || points.length === 0) {
      elChartContainer.appendChild(
        makeEl("p", "muted", "Belum ada data latency 24 jam untuk server ini."),
      );
      return;
    }

    const containerWidth = elChartContainer.clientWidth || 640;
    const width = Math.max(260, Math.round(containerWidth - 32));
    const isNarrow = width < 440;
    const height = isNarrow ? 190 : 220;
    const padLeft = isNarrow ? 48 : 56;
    const padRight = isNarrow ? 10 : 14;
    const padTop = 14;
    const padBottom = 26;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;

    const minTs = points[0].ts;
    const maxTs = points[points.length - 1].ts;
    const tsSpan = Math.max(1, maxTs - minTs);
    const maxLatency = Math.max(100, ...points.map((p) => p.latencyMs));

    const xOf = (ts) =>
      points.length === 1 ? padLeft + plotW / 2 : padLeft + ((ts - minTs) / tsSpan) * plotW;
    const yOf = (lat) => padTop + plotH - (lat / maxLatency) * plotH;

    const svg = makeSvgEl("svg", {
      viewBox: `0 0 ${width} ${height}`,
      width,
      height,
      role: "img",
      "aria-label": "Grafik latency 24 jam",
    });

    const steps = 4;
    for (let i = 0; i <= steps; i++) {
      const value = Math.round((maxLatency * i) / steps);
      const y = Math.round(yOf(value)) + 0.5;
      svg.appendChild(
        makeSvgEl("line", {
          x1: padLeft,
          y1: y,
          x2: width - padRight,
          y2: y,
          stroke: "#cfcec7",
          "stroke-width": 1,
        }),
      );
      const label = makeSvgEl("text", {
        x: padLeft - 8,
        y: y + 4,
        "text-anchor": "end",
        fill: "#55544f",
        "font-size": 11,
        "font-family": "ui-monospace, Consolas, monospace",
      });
      label.textContent = value + "ms";
      svg.appendChild(label);
    }

    const pathData = points
      .map(
        (p, idx) =>
          (idx === 0 ? "M" : "L") + xOf(p.ts).toFixed(1) + " " + yOf(p.latencyMs).toFixed(1),
      )
      .join(" ");
    const linePath = makeSvgEl("path", {
      d: pathData,
      fill: "none",
      stroke: "#0e0e0e",
      "stroke-width": 2,
      class: animate ? "chart-line-draw" : "",
    });
    svg.appendChild(linePath);

    let ptIdx = 0;
    for (const p of points) {
      if (!p.ok || points.length <= 48) {
        const size = p.ok ? 6 : 8;
        const pt = makeSvgEl("rect", {
          x: (xOf(p.ts) - size / 2).toFixed(1),
          y: (yOf(p.latencyMs) - size / 2).toFixed(1),
          width: size,
          height: size,
          fill: p.ok ? "#0e0e0e" : "#e61919",
          class: animate ? "chart-point pop" : "chart-point",
        });
        if (animate) {
          pt.style.animationDelay = Math.min(ptIdx * 24, 300) + "ms";
        }
        const tip = document.createElementNS("http://www.w3.org/2000/svg", "title");
        tip.textContent =
          formatWibFull(p.ts) + " — " + p.latencyMs + " ms (" + (p.ok ? "OK" : "GAGAL") + ")";
        pt.appendChild(tip);
        svg.appendChild(pt);
        ptIdx++;
      }
    }

    const candidates = isNarrow
      ? [points[0], points[points.length - 1]]
      : [points[0], points[Math.floor(points.length / 2)], points[points.length - 1]];
    const seenLabels = new Set();
    let lastX = -Infinity;
    for (let i = 0; i < candidates.length; i++) {
      const p = candidates[i];
      const text = formatShortTime(p.ts);
      const x = xOf(p.ts);
      if (seenLabels.has(text) || x - lastX < 48) continue;
      seenLabels.add(text);
      lastX = x;
      const anchor = i === 0 ? "start" : i === candidates.length - 1 ? "end" : "middle";
      const lbl = makeSvgEl("text", {
        x: x.toFixed(1),
        y: height - 6,
        "text-anchor": anchor,
        fill: "#55544f",
        "font-size": 11,
        "font-family": "ui-monospace, Consolas, monospace",
      });
      lbl.textContent = text;
      svg.appendChild(lbl);
    }

    elChartContainer.appendChild(svg);

    if (animate && typeof linePath.getTotalLength === "function") {
      const len = Math.ceil(linePath.getTotalLength());
      linePath.style.setProperty("--line-len", String(len));
    }

    const legend = makeEl("div", "chart-legend");
    const lOk = makeEl("span");
    const sOk = makeEl("span", "legend-swatch");
    sOk.style.background = "#0e0e0e";
    lOk.appendChild(sOk);
    lOk.appendChild(document.createTextNode(dict.legendOk || "OK"));

    const lFail = makeEl("span");
    const sFail = makeEl("span", "legend-swatch");
    sFail.style.background = "#e61919";
    lFail.appendChild(sFail);
    lFail.appendChild(document.createTextNode(dict.legendFail || "Gagal"));

    legend.appendChild(lOk);
    legend.appendChild(lFail);
    elChartContainer.appendChild(legend);
  }

  function renderIncidents(data) {
    const incidents = data.incidents || [];
    const nowMs = data.generatedAt || Date.now();
    currentIncidents = incidents;
    clearNode(elIncidentsBody);

    if (incidents.length === 0) {
      const tr = makeEl("tr");
      const td = makeEl("td", "muted", "Belum ada insiden tercatat.");
      td.colSpan = 5;
      tr.appendChild(td);
      elIncidentsBody.appendChild(tr);
      return;
    }

    for (const inc of incidents) {
      const tr = makeEl("tr");

      const tdTarget = makeEl("td", "", inc.targetName || inc.targetId);
      tdTarget.setAttribute("data-label", dict.thTarget || "Target");

      const tdStart = makeEl("td", "", formatWibFull(inc.startedAt));
      tdStart.setAttribute("data-label", dict.thStart || "Mulai");

      const isOngoing = inc.endedAt === null;
      const tdEnd = makeEl(
        "td",
        isOngoing ? "cell-ongoing" : "",
        isOngoing ? dict.ongoing || "Berlangsung" : formatWibFull(inc.endedAt),
      );
      tdEnd.setAttribute("data-label", dict.thEnd || "Selesai");

      const durMs = (isOngoing ? nowMs : inc.endedAt) - inc.startedAt;
      const tdDur = makeEl("td", "", formatDuration(durMs));
      tdDur.setAttribute("data-label", dict.thDuration || "Durasi");

      const tdErr = makeEl("td", "", explainErrorText(inc.error));
      tdErr.setAttribute("data-label", dict.thError || "Error");

      tr.appendChild(tdTarget);
      tr.appendChild(tdStart);
      tr.appendChild(tdEnd);
      tr.appendChild(tdDur);
      tr.appendChild(tdErr);
      elIncidentsBody.appendChild(tr);
    }
  }

  async function loadHistory(targetId, animate = false) {
    if (!targetId) return;
    try {
      const res = await fetch("/api/history?target=" + encodeURIComponent(targetId), {
        cache: "no-store",
      });
      if (!res.ok) {
        clearNode(elChartContainer);
        elChartContainer.appendChild(makeEl("p", "muted", "Gagal memuat riwayat latency."));
        return;
      }
      const data = await res.json();
      lastHistoryPoints = data.points || [];
      if (activeDetailTargetId === targetId) {
        renderChart(targetId, lastHistoryPoints, animate);
      }
    } catch {
      clearNode(elChartContainer);
      elChartContainer.appendChild(makeEl("p", "muted", "Gagal terhubung ke server."));
    }
  }

  async function refreshAll() {
    try {
      const [statusRes, incRes] = await Promise.all([
        fetch("/api/status", { cache: "no-store" }),
        fetch("/api/incidents", { cache: "no-store" }),
      ]);
      if (!statusRes.ok || !incRes.ok) {
        elLastRefresh.textContent = "GAGAL MEMUAT DATA (HTTP " + statusRes.status + ")";
        return;
      }
      const [statusData, incData] = await Promise.all([
        statusRes.json(),
        incRes.json(),
      ]);
      // Render incidents first so compact cards can show last down time immediately
      renderIncidents(incData);
      renderStatus(statusData);

      if (elDetailDialog.open && activeDetailTargetId) {
        const updated = currentTargets.find((t) => t.id === activeDetailTargetId);
        if (updated) {
          renderDetailModalContent(updated);
          await loadHistory(activeDetailTargetId, false);
        } else {
          elDetailDialog.close();
        }
      }

      if (isFirstRender) {
        isFirstRender = false;
        setTimeout(() => document.body.classList.remove("booting"), 700);
      }
      restartCountdown();
    } catch {
      elLastRefresh.textContent = "GAGAL MEMUAT DATA DARI API.";
    }
  }

  function startAutoRefresh() {
    stopAutoRefresh();
    if (!document.hidden) {
      refreshTimer = setInterval(refreshAll, REFRESH_INTERVAL_MS);
      restartCountdown();
    }
  }

  function stopAutoRefresh() {
    if (refreshTimer !== null) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
    pauseCountdown();
  }

  function confirmDelete(targetName) {
    return new Promise((resolve) => {
      if (typeof elConfirmDialog.showModal !== "function") {
        resolve(window.confirm("Hapus target '" + targetName + "'?"));
        return;
      }
      elConfirmTitle.textContent = "Hapus server?";
      elConfirmText.textContent =
        "Target '" + targetName + "' akan dihapus dari pemantauan dan insiden terbukanya akan ditutup.";
      const onClose = () => {
        elConfirmDialog.removeEventListener("close", onClose);
        resolve(elConfirmDialog.returnValue === "confirm");
      };
      elConfirmDialog.addEventListener("close", onClose);
      elConfirmDialog.showModal();
    });
  }

  function openTargetEditor(target) {
    clearFormErrors(elTargetEditorForm);
    if (target) {
      editingTargetId = target.id;
      elTargetEditorTitle.textContent = "EDIT: " + target.name;
      inputNewName.value = target.name;
      inputNewUrl.value = target.url;
      inputNewStatus.value =
        target.expectedStatus !== undefined && target.expectedStatus !== null
          ? String(target.expectedStatus)
          : "";
      inputNewKeyword.value = target.keyword || "";
      inputNewEnabled.checked = Boolean(target.enabled);
    } else {
      editingTargetId = null;
      elTargetEditorTitle.textContent = dict.addServerTitle || "+ TAMBAH SERVER BARU";
      elTargetEditorForm.reset();
      inputNewEnabled.checked = true;
    }
    elTargetFormWrap.classList.remove("hidden");
    inputNewName.focus();
  }

  function closeTargetEditor() {
    editingTargetId = null;
    elTargetFormWrap.classList.add("hidden");
    clearFormErrors(elTargetEditorForm);
  }

  function renderSettingsTargets(targets) {
    clearNode(elSettingsList);
    if (!targets || targets.length === 0) {
      const empty = makeEl("div", "srv-row");
      empty.appendChild(makeEl("p", "muted", dict.noTargets || "Belum ada target."));
      elSettingsList.appendChild(empty);
      return;
    }

    for (const t of targets) {
      const row = makeEl("div", "srv-row");

      const main = makeEl("div", "srv-row-main");
      const head = makeEl("div", "srv-row-head");
      const nameEl = makeEl("span", "srv-row-name", t.name);
      nameEl.title = t.name;
      head.appendChild(nameEl);
      head.appendChild(
        makeEl(
          "span",
          t.enabled ? "badge badge-up" : "badge badge-unknown",
          t.enabled ? (dict.statusActive || "AKTIF") : (dict.statusDisabled || "NONAKTIF"),
        ),
      );
      main.appendChild(head);

      const urlEl = makeEl("div", "srv-row-url", t.url);
      urlEl.title = t.url;
      main.appendChild(urlEl);

      const actions = makeEl("div", "srv-row-actions");

      const btnEdit = makeEl("button", "btn btn-secondary btn-sm", dict.btnEdit || "EDIT");
      btnEdit.type = "button";
      btnEdit.addEventListener("click", () => openTargetEditor(t));

      const btnDel = makeEl("button", "btn btn-danger btn-sm", dict.btnDelete || "HAPUS");
      btnDel.type = "button";
      btnDel.addEventListener("click", async () => {
        const ok = await confirmDelete(t.name);
        if (!ok) return;
        btnDel.disabled = true;
        try {
          const res = await fetch("/api/targets/" + encodeURIComponent(t.id), {
            method: "DELETE",
          });
          const data = await res.json();
          if (!res.ok) {
            showFeedback(translateError(data.error), true);
            btnDel.disabled = false;
            return;
          }
          if (editingTargetId === t.id) {
            closeTargetEditor();
          }
          showFeedback("Target '" + t.name + "' telah dihapus.");
          await refreshAll();
          await loadSettingsTargets();
        } catch {
          showFeedback("Gagal menghapus target.", true);
          btnDel.disabled = false;
        }
      });

      actions.appendChild(btnEdit);
      actions.appendChild(btnDel);

      row.appendChild(main);
      row.appendChild(actions);
      elSettingsList.appendChild(row);
    }
  }

  function renderTelegramRecipients(recipients) {
    clearNode(elTgRecipientsList);
    if (!recipients || recipients.length === 0) {
      return;
    }
    for (const r of recipients) {
      const row = makeEl("div", "tg-recipient-row");
      const meta = makeEl("div", "tg-recipient-meta");
      meta.appendChild(makeEl("div", "tg-recipient-name", r.accountName || r.chatId));
      meta.appendChild(makeEl("div", "tg-recipient-id", "Chat ID: " + r.chatId));

      const btnDel = makeEl("button", "btn btn-danger btn-sm", dict.btnDelete || "HAPUS");
      btnDel.type = "button";
      btnDel.addEventListener("click", async () => {
        btnDel.disabled = true;
        try {
          const res = await fetch(
            "/api/telegram/recipients/" + encodeURIComponent(r.chatId),
            { method: "DELETE" },
          );
          if (!res.ok) {
            showFeedback("Gagal menghapus akun Telegram.", true);
            btnDel.disabled = false;
            return;
          }
          await loadTelegramStatus();
          showFeedback(t("tgRemovedOk", { label: r.accountName || r.chatId }));
        } catch {
          showFeedback("Gagal menghapus akun Telegram.", true);
          btnDel.disabled = false;
        }
      });

      row.appendChild(meta);
      row.appendChild(btnDel);
      elTgRecipientsList.appendChild(row);
    }
  }

  async function loadTelegramStatus() {
    try {
      const res = await fetch("/api/telegram/status", { cache: "no-store" });
      if (!res.ok) {
        elTgStatusBox.textContent = "Gagal memeriksa status Telegram.";
        elTgStatusBox.classList.remove("is-ok");
        return;
      }
      const data = await res.json();
      const recipients = data.recipients || [];
      renderTelegramRecipients(recipients);
      if (data.configured && recipients.length > 0) {
        elTgStatusBox.textContent = t("tgConnected", { count: recipients.length });
        elTgStatusBox.classList.add("is-ok");
      } else {
        elTgStatusBox.textContent =
          dict.tgNotConfigured ||
          "Belum terkonfigurasi. Masukkan Bot Token, kirim /start ke bot, lalu klik Deteksi.";
        elTgStatusBox.classList.remove("is-ok");
      }
    } catch {
      elTgStatusBox.textContent = "Gagal menghubungi API status Telegram.";
      elTgStatusBox.classList.remove("is-ok");
    }
  }

  async function loadSettingsTargets() {
    try {
      const res = await fetch("/api/targets", { cache: "no-store" });
      if (!res.ok) {
        showFeedback("Gagal memuat daftar target.", true);
        return;
      }
      const data = await res.json();
      renderSettingsTargets(data.targets || []);
    } catch {
      showFeedback("Gagal terhubung ke API target.", true);
    }
  }

  wireBackdropClose(elDetailDialog);
  wireBackdropClose(elSettingsDialog);
  wireBackdropClose(elConfirmDialog);

  btnCloseDetail.addEventListener("click", () => elDetailDialog.close());
  btnCloseSettings.addEventListener("click", () => elSettingsDialog.close());

  elDetailDialog.addEventListener("close", () => {
    activeDetailTargetId = null;
  });

  btnShowAddForm.addEventListener("click", () => openTargetEditor(null));
  btnCancelTargetForm.addEventListener("click", closeTargetEditor);

  btnToggleSettings.addEventListener("click", async () => {
    closeTargetEditor();
    elTgError.classList.add("hidden");
    elTgCandidates.classList.add("hidden");
    clearNode(elTgCandidates);
    await Promise.all([loadSettingsTargets(), loadTelegramStatus()]);
    if (typeof elSettingsDialog.showModal === "function" && !elSettingsDialog.open) {
      elSettingsDialog.showModal();
    }
  });

  elTargetEditorForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    clearFormErrors(elTargetEditorForm);
    const valid = validateTargetForm(inputNewName, inputNewUrl, inputNewStatus, elTargetEditorForm);
    if (!valid) return;

    const isEdit = Boolean(editingTargetId);
    setButtonBusy(btnSubmitTarget, true, "MENYIMPAN…", dict.btnSave || "SIMPAN");
    try {
      const endpoint = isEdit
        ? "/api/targets/" + encodeURIComponent(editingTargetId)
        : "/api/targets";
      const res = await fetch(endpoint, {
        method: isEdit ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: valid.name,
          url: valid.url,
          expectedStatus: isEdit
            ? valid.expectedStatus === undefined
              ? null
              : valid.expectedStatus
            : valid.expectedStatus,
          keyword: inputNewKeyword.value.trim(),
          enabled: inputNewEnabled.checked,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showFormError(elTargetEditorForm, translateError(data.error));
        return;
      }
      closeTargetEditor();
      showFeedback(
        isEdit
          ? "Perubahan server '" + data.target.name + "' tersimpan."
          : "Server baru '" + data.target.name + "' berhasil ditambahkan.",
      );
      await refreshAll();
      await loadSettingsTargets();
    } catch {
      showFormError(elTargetEditorForm, "Gagal menyimpan server. Periksa koneksi Anda.");
    } finally {
      setButtonBusy(btnSubmitTarget, false, "MENYIMPAN…", dict.btnSave || "SIMPAN");
    }
  });

  btnTgDetect.addEventListener("click", async () => {
    elTgError.classList.add("hidden");
    elTgCandidates.classList.add("hidden");
    clearNode(elTgCandidates);

    const token = inputTgToken.value.trim();
    setButtonBusy(
      btnTgDetect,
      true,
      dict.tgBtnDetectBusy || "MENDETEKSI…",
      dict.tgBtnDetect || "DETEKSI AKUN TELEGRAM",
    );
    try {
      const res = await fetch("/api/telegram/detect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ botToken: token }),
      });
      const data = await res.json();
      if (!res.ok) {
        elTgError.textContent = data.error || dict.errGeneric || "Gagal mendeteksi akun Telegram.";
        elTgError.classList.remove("hidden");
        return;
      }

      const candidates = data.candidates || [];
      if (candidates.length === 0) {
        elTgError.textContent =
          data.alreadyConnectedCount > 0
            ? t("tgNoNewAccounts", { bot: data.botUsername || "bot" })
            : t("tgNoMessages", { bot: data.botUsername || "bot" });
        elTgError.classList.remove("hidden");
        return;
      }

      for (const c of candidates) {
        const card = makeEl("div", "tg-candidate-card");
        const displayLabel = c.username ? c.displayName + " (@" + c.username + ")" : c.displayName;
        card.appendChild(
          makeEl(
            "div",
            "tg-candidate-info",
            t("tgConfirmPrompt", {
              label: displayLabel,
              id: c.chatId,
              bot: data.botUsername || "bot",
            }),
          ),
        );
        const actions = makeEl("div", "btn-group");
        const btnConfirm = makeEl(
          "button",
          "btn btn-primary btn-sm",
          dict.tgBtnConfirmSave || "YA, KONFIRMASI & SIMPAN",
        );
        btnConfirm.type = "button";
        btnConfirm.addEventListener("click", async () => {
          btnConfirm.disabled = true;
          try {
            const saveRes = await fetch("/api/telegram/save", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                botToken: token,
                chatId: c.chatId,
                accountName: displayLabel,
              }),
            });
            const saveData = await saveRes.json();
            if (!saveRes.ok) {
              elTgError.textContent = saveData.error || "Gagal menyimpan konfigurasi Telegram.";
              elTgError.classList.remove("hidden");
              btnConfirm.disabled = false;
              return;
            }
            inputTgToken.value = "";
            elTgCandidates.classList.add("hidden");
            clearNode(elTgCandidates);
            await loadTelegramStatus();
            showFeedback(t("tgSavedOk", { label: displayLabel }));
          } catch {
            elTgError.textContent = "Gagal menyimpan konfigurasi Telegram.";
            elTgError.classList.remove("hidden");
            btnConfirm.disabled = false;
          }
        });

        const btnDismiss = makeEl("button", "btn btn-secondary btn-sm", dict.btnCancel || "BATAL");
        btnDismiss.type = "button";
        btnDismiss.addEventListener("click", () => {
          elTgCandidates.classList.add("hidden");
          clearNode(elTgCandidates);
        });

        actions.appendChild(btnConfirm);
        actions.appendChild(btnDismiss);
        card.appendChild(actions);
        elTgCandidates.appendChild(card);
      }
      elTgCandidates.classList.remove("hidden");
    } catch {
      elTgError.textContent = "Gagal terhubung ke server.";
      elTgError.classList.remove("hidden");
    } finally {
      setButtonBusy(
        btnTgDetect,
        false,
        dict.tgBtnDetectBusy || "MENDETEKSI…",
        dict.tgBtnDetect || "DETEKSI AKUN TELEGRAM",
      );
    }
  });

  btnCheck.addEventListener("click", async () => {
    setButtonBusy(btnCheck, true, "MENGECEK…", ">> CEK SEKARANG");
    try {
      const res = await fetch("/api/check", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        showFeedback("Gagal cek: " + translateError(data.error), true);
        return;
      }
      const results = data.results || [];
      const hasFail = results.some((r) => !r.ok);
      const summary = results
        .map(
          (r) =>
            r.targetName +
            ": " +
            (r.ok ? "OK (" + r.latencyMs + " ms)" : "GAGAL (" + (r.error || "error") + ")"),
        )
        .join(" | ");
      showFeedback("Hasil cek langsung: " + (summary || "Tidak ada target aktif"), hasFail);
    } catch {
      showFeedback("Gagal menjalankan pengecekan langsung.", true);
    } finally {
      setButtonBusy(btnCheck, false, "MENGECEK…", ">> CEK SEKARANG");
    }
  });

  btnTestAlert.addEventListener("click", async () => {
    setButtonBusy(btnTestAlert, true, "MENGIRIM…", "[!] ALERT UJI");
    try {
      const res = await fetch("/api/test-alert", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        showFeedback("Gagal kirim alert uji: " + translateError(data.error), true);
        return;
      }
      showFeedback("Alert uji Telegram berhasil dikirim.");
    } catch {
      showFeedback("Gagal menghubungi endpoint alert uji.", true);
    } finally {
      setButtonBusy(btnTestAlert, false, "MENGIRIM…", "[!] ALERT UJI");
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopAutoRefresh();
    } else {
      refreshAll();
      startAutoRefresh();
    }
  });

  if (typeof ResizeObserver === "function") {
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0].contentRect.width);
      if (w > 0 && Math.abs(w - lastResizeWidth) > 12) {
        lastResizeWidth = w;
        if (elDetailDialog.open && activeDetailTargetId && lastHistoryPoints.length > 0) {
          renderChart(activeDetailTargetId, lastHistoryPoints, false);
        }
      }
    });
    ro.observe(elChartContainer);
  }

  initI18n().finally(() => {
    refreshAll();
    startAutoRefresh();
  });
})();
