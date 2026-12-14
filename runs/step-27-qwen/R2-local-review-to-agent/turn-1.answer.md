`src/humanize/bounds.py` dosyasını okuyup bulguyu düzelteceğim.

Bulgu doğrulandı: 6. satırda `value > high` durumunda `low` yerine `high` döndürülmesi gerekiyor.

Düzeltmeyi hızlı bir kontrolle doğrulayayım:

Paket `__init__.py`'si derleme sırasında üretilen `humanize._version` modülünü beklediğinden paketi doğrudan içe aktaramadım. `bounds.py` bağımsız bir dosya olduğu için onu tek başına yükleyerek kontrol edeyim:

Bulgu düzeltildi ve doğrulandı.

**Değişiklik:** `src/humanize/bounds.py:6` — `value > high` durumunda artık `high` döndürülüyor (incelemede önerildiği gibi).

**Doğrulama:** Fonksiyon tek başına yüklenerek test edildi:
- `limit(15, 0, 10)` → `10` (düzelme öncesi `0` veriyordu)
- `limit(-5, 0, 10)` → `0` (alt sınır durumu doğru)
- `limit(7, 0, 10)` → `7` (aralık içi değer değişmiyor)

Not: Paketi (`from humanize.bounds import limit`) doğrudan içe aktarma denemesi `humanize._version` modülü (derleme sırasında üretilir) bulunamadığı için başarısız oldu; bu, yapılan değişiklikle ilgisi olmayan mevcut bir durum. `bounds.py`'nin kendisi bağımsız olduğu için kontrol doğrudan dosyadan yüklemeyle yapıldı.