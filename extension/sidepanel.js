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

async function indexCurrentVideo() {
  if (!state.videoId || state.isLoading) return;
  state.isLoading = true;
  setBadge("Indexing...", "loading");
  updateControls();

  try {
    const res = await fetch(`${state.settings.backendUrl}/index`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        video_id: state.videoId,
        provider: state.settings.provider,
        api_key: state.settings.apiKey || null,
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
    const res = await fetch(`${state.settings.backendUrl}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        video_id: state.videoId,
        question,
        provider: state.settings.provider,
        api_key: state.settings.apiKey || null,
        chat_history: state.chatHistory,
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
