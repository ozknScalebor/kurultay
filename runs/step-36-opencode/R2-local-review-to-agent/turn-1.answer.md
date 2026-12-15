Bulguda bu modül için test olmadığı da belirtildiği üzere, bu dalı yakalayacak testleri ekliyorum:

pytest kurulu değil (bilgisayara bir şey kurmadan devam ediyorum); düzeltmeyi düz Python ile doğruluyorum:

`_version` modülü derleme sırasında üretiliyor; doğrudan dosyadan yükleyerek doğruluyorum:

Düzeltme tamamlandı:

- **src\humanize\bounds.py:6** – `value > high` dalı artık `low` yerine `high` döndürüyor; `limit(10, 0, 5)` doğru şekilde 5 veriyor.
- **tests\test_bounds.py** – Bulguda modül için test bulunmadığı belirtildiğinden, mevcut test tarzına uygun (pytest, parametrize) test dosyası ekledim; tüm dallar (`value < low`, `value > high`, aralık içi ve sınır değerleri) kapsanıyor.

Doğrulama: pytest bu bilgisayarda kurulu olmadığı için (kurulum yapmadım) düzeltmeyi modülü doğrudan yükleyen bir Python betiğiyle kontrol ettim; tüm durumlar geçiyor.