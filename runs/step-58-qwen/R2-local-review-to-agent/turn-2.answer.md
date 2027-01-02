Önce mevcut test düzenine bakıp sonra düzeltme ve testi yapayım.

`bounds.py` henüz `__init__.py`'ye eklenmemiş, o yüzden testi doğrudan `humanize.bounds` modülünden içe aktararak yazarım. Önce düzeltmeyi yapıyorum:

Şimdi sınır durumlarını kapsayan test dosyasını ekliyorum:

Testleri çalıştırıyorum:

pytest bu Python'da kurulu değil; projede hazır bir sanal ortam var mı diye bakıyorum:

Projede hazır bir sanal ortam yok ve bilgisayara paket kurmamam gerekiyor; o yüzden doğrulamayı küçük bir Python komutuyla yapıyorum:

`humanize._version` derleme sırasında üretilen bir modül olduğu için paket olduğu gibi import edilemiyor. `bounds.py`'yi doğrudan yükleyerek doğruluyorum:

Bir iddia başarısız oldu; hangisi olduğunu görmek için sonuçları tek tek yazdırıyorum:

Hata fonksiyonda değil, benim test beklentimdeymiş: `-3`, `[-10, -5]` aralığının **üstünde** (−3 > −5), dolayısıyla doğru sonuç `-5`. Fonksiyon doğru çalışıyor; testteki beklenen değeri düzeltiyorum:

Düzeltilmiş beklentilerle doğrulamayı tekrarlıyorum:

Tamamlandı. Yapılanlar:

**Düzeltme** — `src\humanize\bounds.py:6`: `value > high` durumunda `return low` → `return high` yapıldı. Artık `limit(10, 0, 5)` doğru şekilde `5` döndürüyor.

**Test** — `tests\test_bounds.py` oluşturuldu (projenin mevcut pytest/parametrize düzeniyle uyumlu): aralık içi, alt sınırın altı, üst sınırın üstü, tam sınır değerleri ve negatif aralıklar — toplam 10 durum. Eleştirideki `value > high` senaryosu da kapsanıyor.

**Doğrulama** — Bu bilgisayarda pytest kurulu değil ve paket derlenmeden import edilemiyor (`humanize._version` derleme sırasında üretiliyor), dolayısıyla pytest paketini çalıştıramadım; bilgisayara da bir şey kurmamam gerektiği için kurmadım. Onun yerine `bounds.py`'yi doğrudan yükleyip 10 durumun tamamını doğruladım — hepsi geçiyor. Bu sırada kendi testimdeki bir beklenti hatasını da yakaladım: `limit(-3, -10, -5)` için `-3` değeri aslında aralığın üstünde (−3 > −5), doğru sonuç `-5` olduğundan testteki beklenen değeri düzelttim; fonksiyonun mantığı zaten doğruydu.

Not: `limit` henüz `src\humanize\__init__.py`'ye dışa aktarılmamış; test onu doğrudan `humanize.bounds`'tan içe aktarıyor. Pakete açmak isterseniz onu ayrıca ekleyebilirim.