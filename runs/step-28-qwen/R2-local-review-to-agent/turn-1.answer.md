İnceleme bulgusunu düzeltmek için önce `src/humanize/bounds.py` dosyasını okuyorum.

Hata net: `value > high` durumunda `low` yerine `high` döndürülüyor. Düzeltiyorum.

Düzeltmeyi, bulgudaki örnek dahil hızlı bir Python komutuyla doğruluyorum.

Paketin `__init__.py`'si derleme zamanında üretilen `humanize._version` modülünü arıyor; paketi kurmadan modülü doğrudan yükleyerek doğrulayayım.

Bulgu düzeltildi.

**Değişiklik** — `src/humanize/bounds.py`:

```python
def limit(value, low, high):
    """Return value limited to the range [low, high]."""
    if value < low:
        return low
    if value > high:
        return high
    return value
```

`value > high` dalında hatalı olan `return low`, inceleyicinin önerdiği gibi `return high` olarak değiştirildi.

**Doğrulama** — Modül, paketi kurmadan doğrudan yüklenerek sınır durumları test edildi:
- `limit(10, 0, 5)` → `5` (bulgudaki örnek; önceden hatalı şekilde `0` dönüyordu)
- `limit(-1, 0, 5)` → `0` (alt sınır çalışıyor)
- `limit(3, 0, 5)` → `3` (aralık içi değer değişmiyor)
- `limit(0, 0, 5)` → `0`, `limit(5, 0, 5)` → `5` (sınır değerleri doğru)