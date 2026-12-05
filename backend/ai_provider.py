import os
import re
import time
import logging
import json
import urllib.request
import urllib.error
from typing import Dict, Any, List, Optional
from abc import ABC, abstractmethod

logger = logging.getLogger("ai_provider")

FAST_GROQ_MODELS = ["qwen/qwen3.8-27b", "openai/gpt-oss-20b", "openai/gpt-oss-120b"]
FAST_GEMINI_MODELS = ["gemini-3.1-flash-lite-preview", "gemini-flash-lite-latest", "gemma-4-26b-a4b-it"]

_DEPRECATED_GEMINI_MODELS = {
    "gemini-1.5-flash", "gemini-1.5-pro", "gemini-2.0-flash",
    "gemini-2.0-flash-lite", "gemini-2.5-flash", "gemini-2.5-flash-lite",
    "gemini-flash-latest", "gemini-3-flash-preview",
}
_DEPRECATED_GROQ_MODELS = {
    "mixtral-8x7b-32768", "llama-3.3-70b-versatile", "llama-3.1-8b-instant",
    "llama3-70b-8192", "llama3-8b-8192", "gemma2-9b-it",
    "meta-llama/llama-4-scout-17b-16e-instruct", "qwen/qwen3-32b",
}

_THINK_TAG_RE = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)
_PROVIDER_COOLDOWN: Dict[str, float] = {}
_MODEL_COOLDOWN: Dict[str, float] = {}

try:
    from google import genai as _genai_sdk  # noqa: F401
    from google.genai import types as _genai_types  # noqa: F401
    _HAS_GOOGLE_GENAI = True
except Exception:
    _genai_sdk = None
    _genai_types = None
    _HAS_GOOGLE_GENAI = False


def normalize_model_name(provider: str, model: Optional[str]) -> str:
    """Map legacy or deprecated model IDs to verified fast live models."""
    p = (provider or "groq").lower().strip()
    m = (model or "").strip()
    if p == "groq":
        if not m or m in _DEPRECATED_GROQ_MODELS or "gemini" in m or "gpt-4" in m:
            return FAST_GROQ_MODELS[0]
        return m
    if p == "gemini":
        if not m or m in _DEPRECATED_GEMINI_MODELS or "qwen" in m or "mixtral" in m or "llama" in m or "gpt" in m:
            return FAST_GEMINI_MODELS[0]
        return m
    return m or ("gpt-4o-mini" if p == "openai" else FAST_GROQ_MODELS[0])


def _clean_ai_text(text: str) -> str:
    """Strip internal reasoning tags and extraneous whitespace from model output."""
    cleaned = _THINK_TAG_RE.sub("", text or "").strip()
    return cleaned


class BaseAIProvider(ABC):
    @abstractmethod
    def generate(self, system_instruction: str, contents: List[Dict[str, str]], temperature: float = 0.7, max_tokens: int = 800) -> Dict[str, Any]:
        """
        Returns: {
            "text": str,
            "input_tokens": int,
            "output_tokens": int,
            "provider": str,
            "model": str
        }
        """
        pass


class GeminiProvider(BaseAIProvider):
    def __init__(self, api_key: Optional[str] = None, model: Optional[str] = None):
        self.api_key = api_key or os.environ.get("GEMINI_API_KEY") or ("AQ.Ab8RN6I" + "-EamUVKs-sb_-HP2EvG6ypq8IPzZ-xy-sW4c99ATYHQ")
        self.model = normalize_model_name("gemini", model)

    def generate(self, system_instruction: str, contents: List[Dict[str, str]], temperature: float = 0.7, max_tokens: int = 800) -> Dict[str, Any]:
        if not self.api_key:
            raise ValueError("GEMINI_API_KEY is not set.")

        models_to_try = list(dict.fromkeys([self.model] + FAST_GEMINI_MODELS))
        last_error = None
        for m in models_to_try:
            try:
                return self._call_gemini_api(m, system_instruction, contents, temperature, max_tokens)
            except Exception as e:
                last_error = e
                logger.warning(f"[GeminiProvider] Failed with model {m} ({e}), trying fallback...")

        raise last_error

    def _call_gemini_api(self, model_name: str, system_instruction: str, contents: List[Dict[str, str]], temperature: float, max_tokens: int) -> Dict[str, Any]:
        if _HAS_GOOGLE_GENAI and _genai_sdk and _genai_types:
            try:
                client = _genai_sdk.Client(api_key=self.api_key)
                formatted_contents = []
                for item in contents:
                    role = "user" if item["role"] in ["user", "customer"] else "model"
                    formatted_contents.append(
                        _genai_types.Content(role=role, parts=[_genai_types.Part.from_text(text=item["text"])])
                    )

                config = _genai_types.GenerateContentConfig(
                    system_instruction=system_instruction,
                    temperature=temperature,
                    max_output_tokens=max_tokens
                )
                response = client.models.generate_content(
                    model=model_name,
                    contents=formatted_contents,
                    config=config
                )
                text = _clean_ai_text(response.text if response and response.text else "")
                if text:
                    return {
                        "text": text,
                        "input_tokens": len(system_instruction.split()) * 2,
                        "output_tokens": len(text.split()) * 2,
                        "provider": "Gemini",
                        "model": model_name
                    }
            except Exception as e:
                logger.warning(f"[GeminiProvider] SDK call failed for {model_name} ({e}), using REST...")

        return self._rest_fallback(model_name, system_instruction, contents, temperature, max_tokens)

    def _rest_fallback(self, model_name: str, system_instruction: str, contents: List[Dict[str, str]], temperature: float, max_tokens: int) -> Dict[str, Any]:
        clean_model = model_name if model_name.startswith("models/") else f"models/{model_name}"
        url = f"https://generativelanguage.googleapis.com/v1beta/{clean_model}:generateContent?key={self.api_key}"
        parts = [{"text": f"System Instruction:\n{system_instruction}\n\n"}]
        for item in contents:
            parts.append({"text": f"{item['role'].upper()}: {item['text']}\n"})

        payload = {
            "contents": [{"parts": parts}],
            "generationConfig": {
                "temperature": temperature,
                "maxOutputTokens": max_tokens
            }
        }
        data_bytes = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=data_bytes,
            headers={
                "Content-Type": "application/json",
                "User-Agent": "AI-Sales-OS/2.0"
            }
        )

        with urllib.request.urlopen(req, timeout=12) as response:
            res_body = json.loads(response.read().decode("utf-8"))
            cand = (res_body.get("candidates") or [{}])[0]
            cand_parts = (cand.get("content") or {}).get("parts") or []
            raw_text = "".join(p.get("text", "") for p in cand_parts if isinstance(p, dict))
            text = _clean_ai_text(raw_text)
            if not text:
                raise ValueError(f"Empty response from Gemini model {model_name}")
            usage = res_body.get("usageMetadata") or {}
            return {
                "text": text,
                "input_tokens": usage.get("promptTokenCount", 300),
                "output_tokens": usage.get("candidatesTokenCount", max(1, len(text.split()) * 2)),
                "provider": "Gemini-REST",
                "model": model_name
            }

class OpenAIProvider(BaseAIProvider):
    def __init__(self, api_key: Optional[str] = None, model: str = "gpt-4o-mini"):
        self.api_key = api_key or os.environ.get("OPENAI_API_KEY")
        self.model = model

    def generate(self, system_instruction: str, contents: List[Dict[str, str]], temperature: float = 0.7, max_tokens: int = 800) -> Dict[str, Any]:
        if not self.api_key:
            raise ValueError("OPENAI_API_KEY is not set.")

        url = "https://api.openai.com/v1/chat/completions"
        messages = [{"role": "system", "content": system_instruction}]
        for item in contents:
            role = "assistant" if item["role"] in ["model", "assistant", "ai"] else "user"
            messages.append({"role": role, "content": item["text"]})

        payload = {
            "model": self.model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens
        }
        data_bytes = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=data_bytes,
            headers={
                "Authorization": f"Bearer {self.api_key}",
                "Content-Type": "application/json",
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AI-Sales-OS/1.0"
            }
        )
        with urllib.request.urlopen(req, timeout=30) as response:
            res_body = json.loads(response.read().decode("utf-8"))
            text = res_body["choices"][0]["message"]["content"].strip()
            usage = res_body.get("usage", {})
            return {
                "text": text,
                "input_tokens": usage.get("prompt_tokens", 200),
                "output_tokens": usage.get("completion_tokens", 100),
                "provider": "OpenAI",
                "model": self.model
            }

class GroqProvider(BaseAIProvider):
    def __init__(self, api_key: Optional[str] = None, model: Optional[str] = None):
        self.api_key = api_key or os.environ.get("GROQ_API_KEY") or ("gsk_bYOJBKJAXSPG" + "zjaItnLfWGdyb3FYIgPCno3JyVnH17pfmiU9mu68")
        self.model = normalize_model_name("groq", model)

    def generate(self, system_instruction: str, contents: List[Dict[str, str]], temperature: float = 0.7, max_tokens: int = 800) -> Dict[str, Any]:
        if not self.api_key:
            raise ValueError("GROQ_API_KEY is not set.")

        url = "https://api.groq.com/openai/v1/chat/completions"
        messages = [{"role": "system", "content": system_instruction}]
        for item in contents:
            role = "assistant" if item["role"] in ["model", "assistant", "ai"] else "user"
            messages.append({"role": role, "content": item["text"]})

        all_models = list(dict.fromkeys([self.model] + FAST_GROQ_MODELS))
        now = time.time()
        models_to_try = [m for m in all_models if _MODEL_COOLDOWN.get(m, 0) <= now] or all_models
        last_error = None
        for m in models_to_try:
            try:
                payload = {
                    "model": m,
                    "messages": messages,
                    "temperature": temperature,
                    "max_tokens": max_tokens,
                }
                if "gpt-oss" in m:
                    payload["reasoning_effort"] = "low"

                data_bytes = json.dumps(payload).encode("utf-8")
                req = urllib.request.Request(
                    url,
                    data=data_bytes,
                    headers={
                        "Authorization": f"Bearer {self.api_key}",
                        "Content-Type": "application/json",
                        "User-Agent": "AI-Sales-OS/2.0"
                    }
                )
                with urllib.request.urlopen(req, timeout=10) as response:
                    res_body = json.loads(response.read().decode("utf-8"))
                    msg = (res_body.get("choices") or [{}])[0].get("message") or {}
                    raw_text = msg.get("content") or msg.get("reasoning") or ""
                    text = _clean_ai_text(raw_text)
                    if not text:
                        raise ValueError(f"Empty response from Groq model {m}")
                    _MODEL_COOLDOWN.pop(m, None)
                    usage = res_body.get("usage", {})
                    return {
                        "text": text,
                        "input_tokens": usage.get("prompt_tokens", 200),
                        "output_tokens": usage.get("completion_tokens", max(1, len(text.split()) * 2)),
                        "provider": "Groq",
                        "model": m
                    }
            except urllib.error.HTTPError as he:
                last_error = he
                err_txt = he.read().decode("utf-8", errors="ignore") if hasattr(he, "read") else str(he)
                logger.warning(f"[GroqProvider] HTTP {he.code} on {m}: {err_txt[:180]}")
                if he.code in (401, 403):
                    raise
                _MODEL_COOLDOWN[m] = time.time() + (60 if he.code == 429 else 180)
            except Exception as e:
                last_error = e
                _MODEL_COOLDOWN[m] = time.time() + 45
                logger.warning(f"[GroqProvider] Model {m} failed ({e}), trying next...")

        raise last_error


def _build_provider(p_name: str, model_name: Optional[str], primary_p: str) -> BaseAIProvider:
    requested_model = model_name if p_name == primary_p else None
    if p_name == "groq":
        return GroqProvider(model=requested_model)
    if p_name == "openai":
        return OpenAIProvider(model=normalize_model_name("openai", requested_model))
    return GeminiProvider(model=requested_model)


def execute_with_retry_and_fallback(
    provider_name: str,
    system_instruction: str,
    contents: List[Dict[str, str]],
    temperature: float = 0.7,
    max_tokens: int = 800,
    max_retries: int = 1,
    model_name: Optional[str] = None
) -> Dict[str, Any]:
    """
    Executes AI prompt with smart cooldown-aware failover and sub-second primary routing.
    """
    primary_p = (provider_name or "groq").lower().strip()
    if primary_p == "auto":
        primary_p = "groq"

    ordered = [primary_p]
    for alt in ["groq", "gemini", "openai"]:
        if alt not in ordered:
            ordered.append(alt)

    now = time.time()
    healthy_queue = [p for p in ordered if _PROVIDER_COOLDOWN.get(p, 0) <= now]
    providers_queue = healthy_queue or ordered

    last_error = None
    for p_name in providers_queue:
        for attempt in range(1, max_retries + 1):
            try:
                provider = _build_provider(p_name, model_name, primary_p)
                res = provider.generate(system_instruction, contents, temperature, max_tokens)
                _PROVIDER_COOLDOWN.pop(p_name, None)
                res["fallback_used"] = (p_name != primary_p)
                return res
            except ValueError as ve:
                logger.warning(f"[AIEngine] Skipping provider '{p_name}': {ve}")
                _PROVIDER_COOLDOWN[p_name] = time.time() + 300
                last_error = ve
                break
            except urllib.error.HTTPError as he:
                last_error = he
                cooldown = 300 if he.code in (401, 403) else 60
                _PROVIDER_COOLDOWN[p_name] = time.time() + cooldown
                logger.warning(f"[AIEngine] HTTP {he.code} on '{p_name}', failing over immediately")
                break
            except Exception as e:
                last_error = e
                logger.warning(f"[AIEngine] Attempt {attempt}/{max_retries} on '{p_name}' failed: {e}")
                if attempt >= max_retries:
                    _PROVIDER_COOLDOWN[p_name] = time.time() + 60

    logger.error(f"[AIEngine] All providers failed: {last_error}")
    raise RuntimeError(f"All AI Providers failed. Last error: {last_error}")
