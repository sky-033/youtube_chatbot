/**
 * Side panel controller for YouTube RAG Chatbot.
 */

const DEFAULT_SETTINGS = {
  provider: "gemini",
  apiKey: "",
  backendUrl: "https://youtube-chatbot-fat2.onrender.com",
};

const state = {
  videoId: null,
  videoTitle: "",
  indexedVideos: new Set(),
  transcripts: new Map(), // videoId -> transcript string
  chatHistory: [], // { role: "user" | "assistant", content: string }
  isLoading: false,
  settings: { ...DEFAULT_SETTINGS },
};

const els = {
  settingsToggleBtn: document.getElementById("settingsToggleBtn"),
  settingsPanel: document.getElementById("settingsPanel"),
  providerSelect: document.getElementById("providerSelect"),
  apiKeyInput: document.getElementById("apiKeyInput"),
  backendUrlInput: document.getElementById("backendUrlInput"),
  saveSettingsBtn: document.getElementById("saveSettingsBtn"),
  settingsSavedMsg: document.getElementById("settingsSavedMsg"),
  clearBtn: document.getElementById("clearBtn"),
  statusBadge: document.getElementById("statusBadge"),
  providerBadge: document.getElementById("providerBadge"),
  videoTitle: document.getElementById("videoTitle"),
  videoIdLabel: document.getElementById("videoIdLabel"),
  indexBtn: document.getElementById("indexBtn"),
  chatMessages: document.getElementById("chatMessages"),
  chatForm: document.getElementById("chatForm"),
  questionInput: document.getElementById("questionInput"),
  sendBtn: document.getElementById("sendBtn"),
  chips: Array.from(document.querySelectorAll(".chip")),
};

function extractVideoId(urlString) {
  if (!urlString) return null;
  try {
    const url = new URL(urlString);
    if (url.hostname.includes("youtube.com")) {
      if (url.pathname === "/watch") return url.searchParams.get("v");
      if (url.pathname.startsWith("/shorts/")) return url.pathname.split("/")[2] || null;
      if (url.pathname.startsWith("/live/")) return url.pathname.split("/")[2] || null;
    }
    if (url.hostname === "youtu.be") {
      return url.pathname.slice(1).split("/")[0] || null;
    }
  } catch {
    return null;
  }
  return null;
}

function setBadge(text, variant) {
  els.statusBadge.textContent = text;
  els.statusBadge.className = `badge badge-${variant}`;
}

function updateControls() {
  const hasVideo = Boolean(state.videoId);
  const canInteract = hasVideo && !state.isLoading;
  els.indexBtn.disabled = !canInteract;
  els.questionInput.disabled = !canInteract;
  els.sendBtn.disabled = !canInteract || !els.questionInput.value.trim();
  els.chips.forEach((chip) => {
    chip.disabled = !canInteract;
  });
}

function renderEmptyState() {
  els.chatMessages.innerHTML = `
    <div class="empty-state">
      <p>Ask any question about the current YouTube video.</p>
      <p class="hint">The transcript is indexed into FAISS on your local FastAPI backend.</p>
    </div>
  `;
}

function appendMessage(role, content, sources = []) {
  const empty = els.chatMessages.querySelector(".empty-state");
  if (empty) empty.remove();

  const div = document.createElement("div");
  div.className = `message ${role}`;
  div.textContent = content;

  if (role === "assistant" && Array.isArray(sources) && sources.length > 0) {
    const details = document.createElement("details");
    details.className = "sources-toggle";
    const summary = document.createElement("summary");
    summary.textContent = `Retrieved context (${sources.length} chunks)`;
    details.appendChild(summary);

    const ul = document.createElement("ul");
    ul.className = "sources-list";
    sources.forEach((snippet) => {
      const li = document.createElement("li");
      li.textContent = `${snippet}...`;
      ul.appendChild(li);
    });
    details.appendChild(ul);
    div.appendChild(details);
  }

  els.chatMessages.appendChild(div);
  els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
  return div;
}

function setActiveVideo(videoId, title) {
  const changed = videoId !== state.videoId;
  state.videoId = videoId;
  state.videoTitle = (title || "").replace(/\s*-\s*YouTube$/, "");

  if (changed) {
    state.chatHistory = [];
    renderEmptyState();
  }

  if (!videoId) {
    setBadge("Not on YouTube", "idle");
    els.videoTitle.textContent = "Open a YouTube video to start chatting.";
    els.videoIdLabel.textContent = "No video detected";
  } else {
    els.videoTitle.textContent = state.videoTitle || "YouTube Video";
    els.videoIdLabel.textContent = `ID: ${videoId}`;
    const cacheKey = `${videoId}:${state.settings.provider}`;
    if (state.indexedVideos.has(cacheKey)) {
      setBadge("Indexed", "ready");
    } else {
      setBadge("Ready", "idle");
    }
  }
  updateControls();
}

async function detectCurrentTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) {
      setActiveVideo(extractVideoId(tab.url), tab.title || "");
    }
  } catch {
    setActiveVideo(null, "");
  }
}

async function loadSettings() {
  const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
  state.settings = {
    provider: stored.provider || "openai",
    apiKey: stored.apiKey || "",
    backendUrl: (stored.backendUrl || "http://127.0.0.1:8000").replace(/\/+$/, ""),
  };
  els.providerSelect.value = state.settings.provider;
  els.apiKeyInput.value = state.settings.apiKey;
  els.backendUrlInput.value = state.settings.backendUrl;
  els.providerBadge.textContent = state.settings.provider;
}

async function saveSettings() {
  state.settings = {
    provider: els.providerSelect.value,
    apiKey: els.apiKeyInput.value.trim(),
    backendUrl: (els.backendUrlInput.value.trim() || "http://127.0.0.1:8000").replace(/\/+$/, ""),
  };
  await chrome.storage.local.set(state.settings);
  els.providerBadge.textContent = state.settings.provider;
  els.settingsSavedMsg.classList.remove("hidden");
  setTimeout(() => els.settingsSavedMsg.classList.add("hidden"), 1800);
  setActiveVideo(state.videoId, state.videoTitle);
}

async function fetchTranscriptFromYouTubeTab(videoId) {
  if (state.transcripts.has(videoId)) {
    return state.transcripts.get(videoId);
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    throw new Error("No active YouTube tab found.");
  }

  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: "MAIN",
    args: [videoId],
    func: async (targetVideoId) => {
      function extractJsonArrayAfterKey(text, key) {
        const idx = text.indexOf(key);
        if (idx === -1) return null;
        const start = text.indexOf("[", idx + key.length);
        if (start === -1) return null;
        let depth = 0;
        let inString = false;
        let escaped = false;
        for (let i = start; i < text.length; i++) {
          const ch = text[i];
          if (escaped) {
            escaped = false;
            continue;
          }
          if (ch === "\\" && inString) {
            escaped = true;
            continue;
          }
          if (ch === '"') {
            inString = !inString;
            continue;
          }
          if (!inString) {
            if (ch === "[") depth++;
            else if (ch === "]") {
              depth--;
              if (depth === 0) {
                return JSON.parse(text.slice(start, i + 1));
              }
            }
          }
        }
        return null;
      }

      function findTranscriptParams(obj) {
        if (!obj || typeof obj !== "object") return null;
        if (obj.getTranscriptEndpoint?.params) return obj.getTranscriptEndpoint.params;
        if (Array.isArray(obj)) {
          for (const item of obj) {
            const found = findTranscriptParams(item);
            if (found) return found;
          }
        } else {
          for (const val of Object.values(obj)) {
            const found = findTranscriptParams(val);
            if (found) return found;
          }
        }
        return null;
      }

      function decodeEntities(str) {
        return str
          .replace(/&amp;/g, "&")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
          .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
          .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCharCode(parseInt(h, 16)));
      }

      async function parseTimedText(url) {
        const res = await fetch(url, { credentials: "include" });
        const raw = await res.text();
        if (!raw || !raw.trim()) return null;

        if (raw.trim().startsWith("{")) {
          const data = JSON.parse(raw);
          const parts = [];
          for (const ev of data.events || []) {
            if (!ev.segs) continue;
            const line = ev.segs.map((s) => s.utf8 || "").join("").replace(/\s+/g, " ").trim();
            if (line) parts.push(line);
          }
          return parts.join(" ").trim() || null;
        }

        const matches = Array.from(raw.matchAll(/<(?:text|p)\b[^>]*>([\s\S]*?)<\/(?:text|p)>/g));
        const text = matches
          .map((m) => decodeEntities(m[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim())
          .filter(Boolean)
          .join(" ");
        return text || null;
      }

      try {
        // 1. Try YouTube's DOM transcript segments if already open
        const domSegments = Array.from(document.querySelectorAll("ytd-transcript-segment-renderer .segment-text"));
        if (domSegments.length > 0) {
          const domText = domSegments.map((el) => el.textContent.trim()).filter(Boolean).join(" ");
          if (domText) return { transcript: domText };
        }

        // 2. Fetch captionTracks via Innertube ANDROID player API (returns timedtext URLs without pot-token gating)
        let apiKey = window.ytcfg?.get?.("INNERTUBE_API_KEY") || null;
        if (!apiKey) {
          const html = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(targetVideoId)}`, {
            credentials: "include",
          }).then((r) => r.text());
          const keyMatch = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/);
          apiKey = keyMatch ? keyMatch[1] : null;
        }

        if (apiKey) {
          const playerRes = await fetch(
            `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(apiKey)}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                context: {
                  client: {
                    clientName: "ANDROID",
                    clientVersion: "20.10.38",
                  },
                },
                videoId: targetVideoId,
              }),
            }
          );
          if (playerRes.ok) {
            const playerJson = await playerRes.json();
            const tracks = playerJson?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
            if (tracks.length > 0) {
              const enManual = tracks.find((t) => t.languageCode?.startsWith("en") && t.kind !== "asr");
              const enAny = tracks.find((t) => t.languageCode?.startsWith("en"));
              const chosen = enManual || enAny || tracks[0];
              if (chosen?.baseUrl) {
                const jsonUrl = chosen.baseUrl.includes("fmt=") ? chosen.baseUrl : `${chosen.baseUrl}&fmt=json3`;
                const text = (await parseTimedText(jsonUrl)) || (await parseTimedText(chosen.baseUrl));
                if (text) return { transcript: text };
              }
            }
          }
        }

        // 3. Fallback: YouTube's internal get_transcript endpoint
        const appData = document.querySelector("ytd-app")?.data || window.ytInitialData;
        const params = findTranscriptParams(appData);
        const context = window.ytcfg?.get?.("INNERTUBE_CONTEXT");
        if (params && apiKey && context) {
          const trRes = await fetch(`https://www.youtube.com/youtubei/v1/get_transcript?key=${encodeURIComponent(apiKey)}`, {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ context, params }),
          });
          const trJson = await trRes.json();
          const runs = [];
          const walk = (node) => {
            if (!node || typeof node !== "object") return;
            if (node.transcriptSegmentRenderer?.snippet?.runs) {
              runs.push(node.transcriptSegmentRenderer.snippet.runs.map((r) => r.text || "").join(""));
              return;
            }
            if (Array.isArray(node)) node.forEach(walk);
            else Object.values(node).forEach(walk);
          };
          walk(trJson);
          const text = runs.join(" ").replace(/\s+/g, " ").trim();
          if (text) return { transcript: text };
        }

        return { error: "No captions/transcript found on this YouTube video." };
      } catch (err) {
        return { error: err?.message || "Failed to extract transcript from YouTube tab." };
      }
    },
  });

  const payload = results?.[0]?.result;
  if (!payload?.transcript) {
    throw new Error(payload?.error || "Could not extract transcript from the active YouTube tab.");
  }
  state.transcripts.set(videoId, payload.transcript);
  return payload.transcript;
}

async function indexCurrentVideo() {
  if (!state.videoId || state.isLoading) return;
  state.isLoading = true;
  setBadge("Indexing...", "loading");
  updateControls();

  try {
    const transcript = await fetchTranscriptFromYouTubeTab(state.videoId);
    const res = await fetch(`${state.settings.backendUrl}/index`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        video_id: state.videoId,
        provider: state.settings.provider,
        api_key: state.settings.apiKey || null,
        transcript,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || `HTTP ${res.status}`);
    }
    state.indexedVideos.add(`${state.videoId}:${state.settings.provider}`);
    setBadge(`Indexed (${data.chunk_count} chunks)`, "ready");
  } catch (err) {
    setBadge("Index failed", "error");
    appendMessage("error", `Indexing error: ${err.message}`);
  } finally {
    state.isLoading = false;
    updateControls();
  }
}

async function sendQuestion(questionText) {
  const question = questionText.trim();
  if (!question || !state.videoId || state.isLoading) return;

  state.isLoading = true;
  els.questionInput.value = "";
  appendMessage("user", question);
  const thinkingEl = appendMessage("assistant", "Thinking...");
  setBadge("Thinking...", "loading");
  updateControls();

  try {
    const cacheKey = `${state.videoId}:${state.settings.provider}`;
    const transcript = state.indexedVideos.has(cacheKey)
      ? null
      : await fetchTranscriptFromYouTubeTab(state.videoId);

    const res = await fetch(`${state.settings.backendUrl}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        video_id: state.videoId,
        question,
        provider: state.settings.provider,
        api_key: state.settings.apiKey || null,
        chat_history: state.chatHistory,
        transcript,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || `HTTP ${res.status}`);
    }

    thinkingEl.remove();
    appendMessage("assistant", data.answer, data.sources || []);
    state.chatHistory.push({ role: "user", content: question });
    state.chatHistory.push({ role: "assistant", content: data.answer });
    state.indexedVideos.add(`${state.videoId}:${state.settings.provider}`);
    setBadge(`Indexed (${data.chunk_count} chunks)`, "ready");
  } catch (err) {
    thinkingEl.remove();
    setBadge("Error", "error");
    appendMessage(
      "error",
      `Error: ${err.message}. Make sure the FastAPI backend is running at ${state.settings.backendUrl}.`
    );
  } finally {
    state.isLoading = false;
    updateControls();
  }
}

els.settingsToggleBtn.addEventListener("click", () => {
  els.settingsPanel.classList.toggle("hidden");
});

els.saveSettingsBtn.addEventListener("click", saveSettings);
els.indexBtn.addEventListener("click", indexCurrentVideo);

els.clearBtn.addEventListener("click", () => {
  state.chatHistory = [];
  renderEmptyState();
});

els.questionInput.addEventListener("input", updateControls);
els.questionInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    sendQuestion(els.questionInput.value);
  }
});

els.chatForm.addEventListener("submit", (event) => {
  event.preventDefault();
  sendQuestion(els.questionInput.value);
});

els.chips.forEach((chip) => {
  chip.addEventListener("click", () => {
    const prompt = chip.getAttribute("data-prompt");
    if (prompt) sendQuestion(prompt);
  });
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "YOUTUBE_TAB_UPDATED") {
    setActiveVideo(message.videoId || null, message.title || "");
  }
});

(async function init() {
  await loadSettings();
  await detectCurrentTab();
})();
