"""FastAPI backend for the YouTube RAG Chatbot Chrome Extension."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Literal

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from rag_pipeline import ConfigurationError, ProviderType, TranscriptError, YouTubeRAGService

load_dotenv(Path(__file__).resolve().parent / ".env")

app = FastAPI(
    title="YouTube RAG Chatbot API",
    description="LangChain + FAISS RAG backend for chatting with YouTube video transcripts.",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

rag_service = YouTubeRAGService()


class ChatTurn(BaseModel):
    """A single turn in the chat conversation."""

    role: Literal["user", "assistant"]
    content: str


class IndexRequest(BaseModel):
    """Request body for pre-indexing a YouTube video transcript."""

    video_id: str = Field(..., min_length=5, max_length=32)
    provider: ProviderType | None = None
    api_key: str | None = None
    force_refresh: bool = False
    transcript: str | None = None


class IndexResponse(BaseModel):
    """Response returned after indexing a YouTube video."""

    video_id: str
    provider: ProviderType
    chunk_count: int
    transcript_length: int
    status: str = "indexed"


class ChatRequest(BaseModel):
    """Request body for asking a question about a YouTube video."""

    video_id: str = Field(..., min_length=5, max_length=32)
    question: str = Field(..., min_length=1, max_length=2000)
    provider: ProviderType | None = None
    api_key: str | None = None
    chat_history: list[ChatTurn] = Field(default_factory=list)
    transcript: str | None = None


class ChatResponse(BaseModel):
    """Response containing the generated answer and retrieved context snippets."""

    video_id: str
    provider: ProviderType
    answer: str
    sources: list[str]
    chunk_count: int


def _resolve_provider(provider: ProviderType | None) -> ProviderType:
    """Resolve provider from request or LLM_PROVIDER environment variable."""
    if provider is not None:
        return provider
    env_provider = os.getenv("LLM_PROVIDER", "openai").strip().lower()
    if env_provider in ("openai", "gemini"):
        return env_provider  # type: ignore[return-value]
    return "openai"


@app.get("/health")
def health_check() -> dict[str, object]:
    """Return server status and whether default API keys are configured."""
    return {
        "status": "ok",
        "default_provider": _resolve_provider(None),
        "has_openai_key": bool(os.getenv("OPENAI_API_KEY", "").strip()),
        "has_google_key": bool(os.getenv("GOOGLE_API_KEY", "").strip()),
    }


@app.post("/index", response_model=IndexResponse)
def index_video(payload: IndexRequest) -> IndexResponse:
    """Fetch and index a YouTube video transcript into FAISS."""
    provider = _resolve_provider(payload.provider)
    try:
        indexed = rag_service.index_video(
            video_id=payload.video_id.strip(),
            provider=provider,
            api_key=payload.api_key,
            force_refresh=payload.force_refresh,
            transcript=payload.transcript,
        )
    except ConfigurationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except TranscriptError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Indexing failed: {exc}") from exc

    return IndexResponse(
        video_id=indexed.video_id,
        provider=indexed.provider,
        chunk_count=indexed.chunk_count,
        transcript_length=indexed.transcript_length,
    )


@app.post("/chat", response_model=ChatResponse)
def chat_with_video(payload: ChatRequest) -> ChatResponse:
    """Answer a question about a YouTube video using the RAG pipeline."""
    provider = _resolve_provider(payload.provider)
    history = [turn.model_dump() for turn in payload.chat_history]
    try:
        answer, sources, indexed = rag_service.answer_question(
            video_id=payload.video_id.strip(),
            question=payload.question.strip(),
            provider=provider,
            api_key=payload.api_key,
            chat_history=history,
            transcript=payload.transcript,
        )
    except ConfigurationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except TranscriptError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Chat failed: {exc}") from exc

    return ChatResponse(
        video_id=indexed.video_id,
        provider=indexed.provider,
        answer=answer,
        sources=sources,
        chunk_count=indexed.chunk_count,
    )
