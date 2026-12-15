"""LangChain RAG pipeline for chatting with YouTube video transcripts."""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Literal

from langchain_community.vectorstores import FAISS
from langchain_core.output_parsers import StrOutputParser
from langchain_core.prompts import PromptTemplate
from langchain_core.runnables import RunnableLambda, RunnableParallel, RunnablePassthrough
from langchain_google_genai import ChatGoogleGenerativeAI, GoogleGenerativeAIEmbeddings
from langchain_openai import ChatOpenAI, OpenAIEmbeddings
from langchain_text_splitters import RecursiveCharacterTextSplitter
from youtube_transcript_api import YouTubeTranscriptApi
from youtube_transcript_api._errors import NoTranscriptFound, TranscriptsDisabled, VideoUnavailable

ProviderType = Literal["openai", "gemini"]


class TranscriptError(Exception):
    """Raised when a YouTube transcript cannot be fetched or is empty."""


class ConfigurationError(Exception):
    """Raised when an LLM provider or API key is missing or invalid."""


@dataclass
class IndexedVideo:
    """Cached FAISS index and metadata for a YouTube video."""

    video_id: str
    provider: ProviderType
    vector_store: FAISS
    chunk_count: int
    transcript_length: int


PROMPT_TEMPLATE = PromptTemplate(
    template=(
        "You are a helpful YouTube video assistant.\n"
        "Answer ONLY from the provided transcript context (and recent conversation if relevant).\n"
        "If the context is insufficient to answer the question, say clearly that the video "
        "transcript does not cover it.\n\n"
        "{history_block}"
        "Transcript Context:\n{context}\n\n"
        "Question: {question}\n"
        "Answer:"
    ),
    input_variables=["context", "question", "history_block"],
)


def _extract_snippet_text(item: object) -> str:
    """Extract text from either a dict snippet (v0.6) or FetchedTranscriptSnippet (v1.x)."""
    if isinstance(item, dict):
        return str(item.get("text", "")).strip()
    return str(getattr(item, "text", "")).strip()


def fetch_youtube_transcript(video_id: str, languages: tuple[str, ...] = ("en", "en-US", "en-GB")) -> str:
    """Fetch and join the transcript text for a YouTube video ID."""
    try:
        api = YouTubeTranscriptApi()
        # youtube-transcript-api >= 1.0 uses instance.fetch(); older versions use classmethod get_transcript().
        if hasattr(api, "fetch"):
            try:
                transcript_items = api.fetch(video_id, languages=list(languages))
            except NoTranscriptFound:
                transcript_list = api.list(video_id)
                first_transcript = next(iter(transcript_list), None)
                if first_transcript is None:
                    raise TranscriptError(f"No transcript found for video '{video_id}'.")
                transcript_items = first_transcript.fetch()
        else:
            try:
                transcript_items = YouTubeTranscriptApi.get_transcript(video_id, languages=list(languages))
            except NoTranscriptFound:
                transcript_list = YouTubeTranscriptApi.list_transcripts(video_id)
                first_transcript = next(iter(transcript_list), None)
                if first_transcript is None:
                    raise TranscriptError(f"No transcript found for video '{video_id}'.")
                transcript_items = first_transcript.fetch()
    except TranscriptsDisabled as exc:
        raise TranscriptError(f"Transcripts are disabled for video '{video_id}'.") from exc
    except VideoUnavailable as exc:
        raise TranscriptError(f"Video '{video_id}' is unavailable.") from exc
    except TranscriptError:
        raise
    except Exception as exc:
        raise TranscriptError(f"Failed to fetch transcript for '{video_id}': {exc}") from exc

    parts = [_extract_snippet_text(item) for item in transcript_items]
    transcript = " ".join(part for part in parts if part)
    if not transcript.strip():
        raise TranscriptError(f"Transcript for video '{video_id}' is empty.")
    return transcript


def _resolve_api_key(provider: ProviderType, api_key: str | None) -> str:
    """Resolve the API key from the request or environment variables."""
    if api_key and api_key.strip():
        return api_key.strip()

    env_var = "OPENAI_API_KEY" if provider == "openai" else "GOOGLE_API_KEY"
    env_key = os.getenv(env_var, "").strip()
    if not env_key:
        raise ConfigurationError(
            f"Missing API key for '{provider}'. Provide it in the extension settings or set {env_var} in backend/.env."
        )
    return env_key


def build_embeddings(provider: ProviderType, api_key: str | None = None):
    """Create the LangChain embeddings model for the selected provider."""
    resolved_key = _resolve_api_key(provider, api_key)
    if provider == "openai":
        model = os.getenv("OPENAI_EMBEDDING_MODEL", "text-embedding-3-small")
        return OpenAIEmbeddings(model=model, api_key=resolved_key)
    if provider == "gemini":
        model = os.getenv("GEMINI_EMBEDDING_MODEL", "models/gemini-embedding-001")
        return GoogleGenerativeAIEmbeddings(model=model, google_api_key=resolved_key)
    raise ConfigurationError(f"Unsupported provider: {provider}")


def build_chat_model(provider: ProviderType, api_key: str | None = None):
    """Create the LangChain chat model for the selected provider."""
    resolved_key = _resolve_api_key(provider, api_key)
    if provider == "openai":
        model = os.getenv("OPENAI_CHAT_MODEL", "gpt-4o-mini")
        return ChatOpenAI(model=model, temperature=0.2, api_key=resolved_key)
    if provider == "gemini":
        model = os.getenv("GEMINI_CHAT_MODEL", "gemini-3.5-flash-lite")
        return ChatGoogleGenerativeAI(model=model, temperature=0.2, google_api_key=resolved_key)
    raise ConfigurationError(f"Unsupported provider: {provider}")


def _format_docs(retrieved_docs) -> str:
    """Format retrieved LangChain Document objects into a single context string."""
    return "\n\n".join(doc.page_content for doc in retrieved_docs)


def _format_history(chat_history: list[dict[str, str]] | None) -> str:
    """Format recent conversation turns for the prompt."""
    if not chat_history:
        return ""
    lines = []
    for turn in chat_history[-6:]:
        role = "User" if turn.get("role") == "user" else "Assistant"
        content = str(turn.get("content", "")).strip()
        if content:
            lines.append(f"{role}: {content}")
    if not lines:
        return ""
    return "Recent Conversation:\n" + "\n".join(lines) + "\n\n"


class YouTubeRAGService:
    """Manages transcript indexing, FAISS caching, and RAG question answering."""

    def __init__(self) -> None:
        self._cache: dict[tuple[str, ProviderType], IndexedVideo] = {}
        self._splitter = RecursiveCharacterTextSplitter(chunk_size=1000, chunk_overlap=200)

    def index_video(
        self,
        video_id: str,
        provider: ProviderType = "openai",
        api_key: str | None = None,
        force_refresh: bool = False,
        transcript: str | None = None,
    ) -> IndexedVideo:
        """Fetch (or use provided) transcript, split into chunks, embed, and store in FAISS."""
        cache_key = (video_id, provider)
        if not force_refresh and cache_key in self._cache:
            return self._cache[cache_key]

        resolved_transcript = transcript.strip() if transcript and transcript.strip() else fetch_youtube_transcript(video_id)
        chunks = self._splitter.create_documents([resolved_transcript])
        embeddings = build_embeddings(provider, api_key=api_key)
        vector_store = FAISS.from_documents(chunks, embeddings)

        indexed = IndexedVideo(
            video_id=video_id,
            provider=provider,
            vector_store=vector_store,
            chunk_count=len(chunks),
            transcript_length=len(resolved_transcript),
        )
        self._cache[cache_key] = indexed
        return indexed

    def answer_question(
        self,
        video_id: str,
        question: str,
        provider: ProviderType = "openai",
        api_key: str | None = None,
        chat_history: list[dict[str, str]] | None = None,
        top_k: int = 4,
        transcript: str | None = None,
    ) -> tuple[str, list[str], IndexedVideo]:
        """Run the LCEL RAG chain for a user question about a YouTube video."""
        indexed = self.index_video(
            video_id=video_id,
            provider=provider,
            api_key=api_key,
            transcript=transcript,
        )
        retriever = indexed.vector_store.as_retriever(search_type="similarity", search_kwargs={"k": top_k})
        llm = build_chat_model(provider, api_key=api_key)

        retrieved_docs = retriever.invoke(question)
        context_text = _format_docs(retrieved_docs)
        history_block = _format_history(chat_history)

        chain = (
            RunnableParallel(
                {
                    "context": RunnableLambda(lambda _: context_text),
                    "question": RunnablePassthrough(),
                    "history_block": RunnableLambda(lambda _: history_block),
                }
            )
            | PROMPT_TEMPLATE
            | llm
            | StrOutputParser()
        )

        answer = chain.invoke(question)
        sources = [doc.page_content[:220] for doc in retrieved_docs]
        return answer, sources, indexed
