# YouTube RAG Chatbot (Chrome Extension)

A Chrome Extension (Manifest V3 Side Panel) + FastAPI + LangChain + FAISS implementation of the CampusX YouTube RAG Chatbot project. It lets you chat with any YouTube video alongside the video player using either **OpenAI** or **Google Gemini**.

## Architecture

- **`extension/`** — Chrome Extension (Manifest V3)
  - `manifest.json`: Side Panel + Tabs + Storage permissions.
  - `background.js`: Opens the Side Panel on icon click and tracks active YouTube tab/video changes.
  - `sidepanel.html`, `sidepanel.css`, `sidepanel.js`: Chat UI, quick prompts, retrieved-context viewer, and persistent settings (`provider`, optional `apiKey`, `backendUrl`).
- **`backend/`** — Python FastAPI + LangChain RAG service
  - `rag_pipeline.py`: Fetches transcripts via `youtube-transcript-api`, splits text with `RecursiveCharacterTextSplitter(chunk_size=1000, chunk_overlap=200)`, embeds and indexes into `FAISS`, and runs an LCEL RAG chain (`RunnableParallel` + `PromptTemplate` + `StrOutputParser`).
  - `main.py`: Exposes `GET /health`, `POST /index`, and `POST /chat` with CORS enabled.

## Setup

### 1. Start the FastAPI Backend

```powershell
cd backend
.\.venv\Scripts\Activate.ps1
copy .env.example .env
# Edit .env to add OPENAI_API_KEY and/or GOOGLE_API_KEY (or enter your key in the extension Settings UI)
uvicorn main:app --host 127.0.0.1 --port 8000 --reload
```

### 2. Load the Chrome Extension

1. Open Chrome and go to `chrome://extensions`.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select the `extension/` folder.
4. Open any YouTube video (`https://www.youtube.com/watch?v=...`) and click the **YouTube RAG Chatbot** extension icon in the toolbar to open the Side Panel.

## Running Backend Tests

```powershell
backend\.venv\Scripts\python.exe -m pytest backend\tests -v
```
