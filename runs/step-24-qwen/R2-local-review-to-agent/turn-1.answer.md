Dosyayı okuyup bulguyu inceleyeyim.

Bulgu doğru: `value > high` durumunda `low` yerine `high` dönmeli. Düzeltiyorum.

Hızlı bir doğrulama yapayım:

Paket `__init__.py` derleme sırasında üretilen `_version` modülünü istiyor. Modülü doğrudan yükleyerek doğrulayayım:

Düzeltme tamamlandı.

**Değişiklik** (`src/humanize/bounds.py:6`): `value > high` durumundaki `return low`, incelemenin önerdiği gibi `return high` olarak değiştirildi. Artık fonksiyon docstring'inin vaat ettiği şekilde [low, high] aralığına kırpma yapıyor.

**Doğrulama**: Modülü doğrudan yükleyerek sınır durumlarını test ettim:
- `limit(11, 0, 10)` → `10` (önceki hatalı davranışta `0` dönecekti)
- `limit(-5, 0, 10)` → `0`
- `limit(5, 0, 10)` → `5`

Not: Modülü paket üzerinden (`from humanize.bounds import limit`) çalıştıramadım, çünkü `humanize/__init__.py` derleme sırasında üretilen `_version` modülünü import ediyor ve modül henüz hiçbir yerden kullanılmadığı için bu doğrudan test yeterli oldu.