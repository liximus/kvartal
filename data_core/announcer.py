"""Local Silero speech for station announcements. Install with python -m data_core.announcer."""
from functools import lru_cache
import hashlib
import importlib.util
import io
import re
import threading
import wave

from data_core.config import CACHE_DIR

MODEL = CACHE_DIR / 'models/v5_ru.pt'
URL = 'https://models.silero.ai/models/tts/ru/v5_ru.pt'
DIGEST = '7ba04d42340fe0398042eed2e0d12d62e23096d626b1b9feff4dcb1309197ab4'
_lock = threading.Lock()
_dl_lock = threading.Lock()
_dl_state: dict[str, object] = {
    'status': 'idle',
    'downloaded': 0,
    'total': 0,
    'error': '',
}


def verified(path):
    if not path.is_file():
        return False
    digest = hashlib.sha256()
    with path.open('rb') as src:
        while chunk := src.read(65536):
            digest.update(chunk)
    return digest.hexdigest() == DIGEST


@lru_cache(maxsize=1)
def _load():
    if not verified(MODEL):
        raise ValueError('Unexpected Silero package')
    import torch
    torch.set_num_threads(2)
    return torch.package.PackageImporter(str(MODEL)).load_pickle('tts_models', 'model')


@lru_cache(maxsize=64)
def _speak(text):
    import torch
    model = _load()
    with torch.inference_mode():
        audio = model.apply_tts(text=text, speaker='aidar', sample_rate=48000)
    return (audio * (26200 / max(.05, float(audio.abs().max())))).short().numpy().astype('<i2').tobytes()


def phrases(name, road=False, arrival=False, following=''):
    def clean(s):
        return re.sub(r'[^\w «»–-]', ' ', s[:72]).strip()
    here, after = clean(name), clean(following)
    if not here:
        return []
    title = 'остановка' if road else 'станция'
    if not arrival:
        return [f'Следующая {title} {here}.']
    result = [f'{title.capitalize()} {here}.']
    if after and after != here:
        result.append(f'Следующая {title} {after}.')
    return result


def announcement(name, road=False, arrival=False, following=''):
    parts = phrases(name, road, arrival, following)
    if not parts or not MODEL.is_file():
        return None
    try:
        with _lock:
            speech = bytes(2 * 24000).join(_speak(s) for s in parts)
    except ImportError:
        return None
    result = io.BytesIO()
    with wave.open(result, 'wb') as audio:
        # A small slowdown and a half-second pause between the two phrases.
        audio.setparams((1, 2, 46080, 0, 'NONE', ''))
        audio.writeframes(speech)
    return result.getvalue()


def install_voice(progress_cb=None):
    import requests
    if verified(MODEL):
        if progress_cb:
            size = MODEL.stat().st_size
            progress_cb(size, size)
        return
    MODEL.parent.mkdir(parents=True, exist_ok=True)
    tmp = MODEL.with_suffix('.part')
    try:
        with requests.get(URL, timeout=90, stream=True) as response, tmp.open('wb') as dest:
            response.raise_for_status()
            try:
                total = int(response.headers.get('Content-Length') or 0)
            except ValueError:
                total = 0
            downloaded = 0
            if progress_cb:
                progress_cb(downloaded, total)
            for chunk in response.iter_content(262144):
                if not chunk:
                    continue
                dest.write(chunk)
                downloaded = dest.tell()
                if progress_cb:
                    progress_cb(downloaded, total)
                if downloaded > 160_000_000:
                    raise ValueError('Voice download exceeded 160 MB')
        if not verified(tmp):
            raise ValueError('Unexpected Silero package')
        tmp.replace(MODEL)
    finally:
        tmp.unlink(missing_ok=True)


def torch_available() -> bool:
    return importlib.util.find_spec('torch') is not None


def voice_status() -> dict[str, object]:
    installed = MODEL.is_file()
    size_bytes = MODEL.stat().st_size if installed else 0
    with _dl_lock:
        state = dict(_dl_state)
    if installed:
        status = 'ready'
    elif state['status'] == 'downloading':
        status = 'downloading'
    elif state['status'] == 'error':
        status = 'error'
    else:
        status = 'missing'
    return {
        'installed': installed,
        'torch_available': torch_available(),
        'status': status,
        'downloaded': int(state['downloaded']),
        'total': int(state['total']),
        'size_bytes': size_bytes,
        'error': str(state['error']),
    }


def start_voice_download() -> dict[str, object]:
    if MODEL.is_file():
        return voice_status()
    with _dl_lock:
        if _dl_state['status'] == 'downloading':
            return voice_status()
        _dl_state.update(status='downloading', downloaded=0, total=0, error='')

    def progress(downloaded: int, total: int) -> None:
        with _dl_lock:
            _dl_state['downloaded'] = downloaded
            _dl_state['total'] = total

    def worker() -> None:
        try:
            install_voice(progress_cb=progress)
            with _dl_lock:
                _dl_state.update(status='idle', error='')
        except Exception as exc:
            with _dl_lock:
                _dl_state.update(status='error', error=str(exc) or exc.__class__.__name__)

    threading.Thread(target=worker, name='voice-download', daemon=True).start()
    return voice_status()


def remove_voice() -> dict[str, object]:
    with _lock:
        _load.cache_clear()
        _speak.cache_clear()
        MODEL.unlink(missing_ok=True)
    with _dl_lock:
        _dl_state.update(status='idle', downloaded=0, total=0, error='')
    return voice_status()


if __name__ == '__main__':
    install_voice()
