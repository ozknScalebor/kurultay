Dosyayı okuyup bulguyu inceleyeyim.

Bulgu doğru: 6. satırda üst sınır aşımında `low` döndürülüyor. İncelemedeki öneriyle düzeltiyorum.

Hızlı bir doğrulama yapayım:

Paketin `__init__.py`'si derleme zamanında üretilen `_version` modülünü istiyor. Fonksiyonu tek başına yükleyerek doğrulayayım:

Bulgu düzeltildi.

**Yapılan değişiklik** — `src/humanize/bounds.py:6`: `value > high` dalında `return low` yerine `return high` yazıldı (incelemedeki öneriyle aynı).

**Doğrulama** — Fonksiyon tek başına yüklenerek sınır durumları test edildi:
- `limit(10, 0, 5)` → `5` (düzelme öncesi `0` döndürüyordu)
- `limit(-3, 0, 5)` → `0` (alt sınır dalı etkilenmedi)
- `limit(3, 0, 5)` → `3` (aralık içi değer etkilenmedi)

Not: `python -c "from humanize.bounds import limit"` denemesi `humanize._version` eksikliğiyle başarısız oldu; bu modül derleme zamanında üretildiği için normal, doğrulamayı dosyayı doğrudan yükleyerek yaptım.