# YouTube RAG Chatbot (Chrome Extension)

A Chrome Extension (Manifest V3 Side Panel) + FastAPI + LangChain + FAISS implementation of the CampusX YouTube RAG Chatbot project. It lets you chat with any YouTube video alongside the video player using either **Google Gemini** or **OpenAI**.

- **Repository:** https://github.com/sky-033/youtube_chatbot
- **Live Backend API:** https://youtube-chatbot-fat2.onrender.com (Health check: `https://youtube-chatbot-fat2.onrender.com/health`)

## Architecture

- **`extension/`** — Chrome Extension (Manifest V3)
  - `manifest.json`: Side Panel + Tabs + Storage + Scripting permissions.
  - `background.js`: Opens the Side Panel on icon click and tracks active YouTube tab/video changes.
  - `sidepanel.html`, `sidepanel.css`, `sidepanel.js`: Chat UI, in-browser YouTube transcript extraction (via Innertube `ANDROID` player API), quick prompts, retrieved-context viewer, and persistent settings (`provider`, optional `apiKey`, `backendUrl` defaulting to `https://youtube-chatbot-fat2.onrender.com`).
- **`backend/`** — Python FastAPI + LangChain RAG service
  - `rag_pipeline.py`: Fetches transcripts via `youtube-transcript-api`, splits text with `RecursiveCharacterTextSplitter(chunk_size=1000, chunk_overlap=200)`, embeds and indexes into `FAISS`, and runs an LCEL RAG chain (`RunnableParallel` + `PromptTemplate` + `StrOutputParser`).
  - `main.py`: Exposes `GET /health`, `POST /index`, and `POST /chat` with CORS enabled.

## Setup

### 1. Backend (Hosted or Local)

The extension is preconfigured to use the hosted Render backend (`https://youtube-chatbot-fat2.onrender.com`).

To run the FastAPI backend locally instead:

```powershell
cd backend
.\.venv\Scripts\Activate.ps1
copy .env.example .env
# Edit .env to add GOOGLE_API_KEY and/or OPENAI_API_KEY (or enter your key in the extension Settings UI)
uvicorn main:app --host 127.0.0.1 --port 8000 --reload
```
Then set **Backend URL** to `http://127.0.0.1:8000` in the extension's **Settings** panel.

### 2. Load the Chrome Extension

1. Open Chrome and go to `chrome://extensions`.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select the `extension/` folder.
4. Open any YouTube video (`https://www.youtube.com/watch?v=...`) and click the **YouTube RAG Chatbot** extension icon in the toolbar to open the Side Panel.

## Running Backend Tests

```powershell
backend\.venv\Scripts\python.exe -m pytest backend\tests -v
```
