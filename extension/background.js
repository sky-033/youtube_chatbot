/**
 * Background service worker for YouTube RAG Chatbot.
 * Opens the side panel when clicking the toolbar icon and broadcasts active YouTube tab changes.
 */

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

function extractVideoId(urlString) {
  if (!urlString) return null;
  try {
    const url = new URL(urlString);
    if (url.hostname.includes("youtube.com")) {
      if (url.pathname === "/watch") {
        return url.searchParams.get("v");
      }
      if (url.pathname.startsWith("/shorts/")) {
        return url.pathname.split("/")[2] || null;
      }
      if (url.pathname.startsWith("/live/")) {
        return url.pathname.split("/")[2] || null;
      }
    }
    if (url.hostname === "youtu.be") {
      return url.pathname.slice(1).split("/")[0] || null;
    }
  } catch {
    return null;
  }
  return null;
}

function notifySidePanel(tab) {
  if (!tab) return;
  const videoId = extractVideoId(tab.url);
  chrome.runtime
    .sendMessage({
      type: "YOUTUBE_TAB_UPDATED",
      videoId,
      title: tab.title || "",
      url: tab.url || "",
    })
    .catch(() => {
      // Side panel may be closed; ignore receiving-end-does-not-exist errors.
    });
}

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    notifySidePanel(tab);
  } catch {
    // Ignore tab lookup errors.
  }
});

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (tab.active && (changeInfo.url || changeInfo.title || changeInfo.status === "complete")) {
    notifySidePanel(tab);
  }
});
