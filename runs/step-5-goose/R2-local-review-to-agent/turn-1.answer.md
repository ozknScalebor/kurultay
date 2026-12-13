Bug net görünüyor. Düzeltiyorum:

Paket `__init__`'i `_version` istediği için doğrudan dosyadan test edeyim:

Düzeltme tamamlandı ve doğrulandı.

## Yapılan değişiklik

**`src/humanize/clamp.py`** — İnceleme bulgusu giderildi:

```python
def clamp(value, low, high):
    """Return value limited to the range [low, high]."""
    if value < low:
        return low
    if value > high:
        return high   # önceden `low` döndürülüyordu (bloker)
    return value
```

## Doğrulama

Modül doğrudan yüklenerek test edildi:

| Çağrı | Sonuç | Beklenen |
|---|---|---|
| `clamp(5, 0, 3)` | `3` ✅ | `3` (bulgudaki örnek — düzeltildi) |
| `clamp(-1, 0, 3)` | `0` ✅ | `0` |
| `clamp(2, 0, 3)` | `2` ✅ | `2` |

Not: `pytest` bu ortamda kurulu olmadığı için `tests/test_number.py` içindeki `clamp` testlerini çalıştıramadım, ancak davranış yukarıdaki gibi doğrudan doğrulandı. Paketin kendi `humanize.clamp`'i (`src/humanize/__init__.py` üzerinden) aynı `clamp.py` fonksiyonunu kullandığından düzeltme orada da geçerli.