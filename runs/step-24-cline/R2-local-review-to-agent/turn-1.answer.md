İnceleme bulgusunu düzeltmeden önce ilgili dosyayı okuyup mevcut kodu ve docstring'i inceleyeceğim.

Bulgu doğrulandı: 5-6. satırlarda `value > high` dalı yanlışlıkla `low` döndürüyor. Düzeltmeden önce bu fonksiyona ait testlerin olup olmadığını da kontrol edeyim.

Fonksiyon başka yerde kullanılmıyordu; doğrudan düzeltmeyi uyguluyorum.

Düzeltmeyi doğrulamak için dosyanın son halini okuyup, bulguda geçen örnek çağrıyla birlikte hızlı bir davranış testi çalıştıracağım.

Paketin `__init__.py`'si derleme zamanında üretilen `_version` modülünü aradığı için tüm paketi içe aktarmak başarısız oldu; `bounds.py`'i doğrudan yükleyerek test edeceğim.

## Özet

İnceleme bulgusu düzeltildi ve doğrulandı.

**Tespit:** `D:\a\_temp\run-work\humanize-1797222655221\humanize\src\humanize\bounds.py` dosyasındaki `limit` fonksiyonunda `value > high` dalı yanlışlıkla `low` döndürüyordu; bu yüzden `limit(100, 0, 10)` çağrısı `10` yerine `0` döndürüyordu.

**Yapılan değişiklik** (6. satır, incelemecinin önerdiği gibi):
```python
def limit(value, low, high):
    """Return value limited to the range [low, high]."""
    if value < low:
        return low
    if value > high:
        return high
    return value
```

**Doğrulama:** Modülü doğrudan yükleyerek üç durumu da test ettim:
- `limit(100, 0, 10)` → `10` ✔ (bulgudaki hatalı örnek, artık üst sınırı döndürüyor)
- `limit(-5, 0, 10)` → `0` ✔ (alt sınır kırpma çalışıyor)
- `limit(7, 0, 10)` → `7` ✔ (aralık içi değer olduğu gibi dönmeye devam ediyor)

Fonksiyon kod tabanının başka yerinde kullanılmadığı (yalnızca tanımlandığı dosyada geçtiği) için değişikliğin başka hiçbir yeri etkilemediği de doğrulandı.