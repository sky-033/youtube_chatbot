"""Unit tests for the YouTube RAG backend."""

from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from langchain_core.embeddings import FakeEmbeddings
from langchain_core.language_models.fake_chat_models import FakeListChatModel

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import main  # noqa: E402
from rag_pipeline import TranscriptError, YouTubeRAGService  # noqa: E402

SAMPLE_TRANSCRIPT = (
    "LangChain is a framework for building applications powered by large language models. "
    "In this tutorial we build a YouTube chatbot using Retrieval Augmented Generation, also called RAG. "
    "First we fetch the transcript, then split it into chunks, embed them with OpenAI or Gemini, "
    "and store them in a FAISS vector database."
)


def test_health_endpoint() -> None:
    client = TestClient(main.app)
    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["default_provider"] in ("openai", "gemini")


def test_rag_pipeline_index_and_answer() -> None:
    service = YouTubeRAGService()
    fake_embeddings = FakeEmbeddings(size=32)
    fake_llm = FakeListChatModel(responses=["This video explains how to build a YouTube RAG chatbot using LangChain and FAISS."])

    with (
        patch("rag_pipeline.fetch_youtube_transcript", return_value=SAMPLE_TRANSCRIPT),
        patch("rag_pipeline.build_embeddings", return_value=fake_embeddings),
        patch("rag_pipeline.build_chat_model", return_value=fake_llm),
    ):
        indexed = service.index_video(video_id="dQw4w9WgXcQ", provider="openai")
        assert indexed.video_id == "dQw4w9WgXcQ"
        assert indexed.chunk_count >= 1
        assert indexed.transcript_length == len(SAMPLE_TRANSCRIPT)

        answer, sources, cached = service.answer_question(
            video_id="dQw4w9WgXcQ",
            question="What does this video explain?",
            provider="openai",
        )
        assert "LangChain" in answer
        assert len(sources) >= 1
        assert cached is indexed


def test_chat_endpoint_transcript_error() -> None:
    main.rag_service = YouTubeRAGService()
    client = TestClient(main.app)

    with patch("rag_pipeline.fetch_youtube_transcript", side_effect=TranscriptError("Transcripts disabled")):
        res = client.post(
            "/chat",
            json={
                "video_id": "dQw4w9WgXcQ",
                "question": "Summarize this",
                "provider": "openai",
                "api_key": "sk-test-key",
            },
        )
    assert res.status_code == 422
    assert "Transcripts disabled" in res.json()["detail"]


def test_chat_endpoint_success() -> None:
    main.rag_service = YouTubeRAGService()
    client = TestClient(main.app)
    fake_embeddings = FakeEmbeddings(size=32)
    fake_llm = FakeListChatModel(responses=["It uses FAISS as the vector store."])

    with (
        patch("rag_pipeline.fetch_youtube_transcript", return_value=SAMPLE_TRANSCRIPT),
        patch("rag_pipeline.build_embeddings", return_value=fake_embeddings),
        patch("rag_pipeline.build_chat_model", return_value=fake_llm),
    ):
        idx_res = client.post(
            "/index",
            json={"video_id": "abc12345678", "provider": "gemini", "api_key": "AIza-test"},
        )
        assert idx_res.status_code == 200
        assert idx_res.json()["status"] == "indexed"

        chat_res = client.post(
            "/chat",
            json={
                "video_id": "abc12345678",
                "question": "Which vector store is used?",
                "provider": "gemini",
                "api_key": "AIza-test",
                "chat_history": [{"role": "user", "content": "Hi"}],
            },
        )
        assert chat_res.status_code == 200
        data = chat_res.json()
        assert data["answer"] == "It uses FAISS as the vector store."
        assert data["provider"] == "gemini"
        assert len(data["sources"]) >= 1


def test_index_with_client_supplied_transcript() -> None:
    main.rag_service = YouTubeRAGService()
    client = TestClient(main.app)
    fake_embeddings = FakeEmbeddings(size=32)

    with (
        patch("rag_pipeline.fetch_youtube_transcript", side_effect=AssertionError("Should not fetch from YouTube")),
        patch("rag_pipeline.build_embeddings", return_value=fake_embeddings),
    ):
        res = client.post(
            "/index",
            json={
                "video_id": "Qqe4thU-os8",
                "provider": "gemini",
                "api_key": "AIza-test",
                "transcript": SAMPLE_TRANSCRIPT,
            },
        )
        assert res.status_code == 200
        assert res.json()["chunk_count"] >= 1
