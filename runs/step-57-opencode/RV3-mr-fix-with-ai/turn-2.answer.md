İkisini de yapıyorum. Önce `Kalem.java`:

Şimdi `SiparisTest.java`'ya sınır ve red testleri:

Derleyip testleri çalıştırıyorum:

Tüm testler geçti. Son hali kontrol edeyim:

Yapılan değişiklikler:

**`src/siparis/Kalem.java`**
- Yorum 1: Sınıfa `MAX_ADET = 1000` sabiti eklendi; kurucuda `adet <= 0` kontrolünün hemen ardına `adet > MAX_ADET` için `IllegalArgumentException` ("quantity must be at most 1000") kontrolü eklendi. `Siparis.ekle` bu kurucuyu kullandığı için tek giriş noktasından iki akış da kapsanıyor.
- Yorum 2: `indirimTutari()`'na, sınıftaki diğer Javadoc'larla aynı üslupta bir cümlelik İngilizce Javadoc eklendi.

**`test/siparis/SiparisTest.java`**
- Sınır testi: 1000 adetlik satır kabul edilir (12.50 × 1000 = 12500.00).
- Red testi: 1001 adet `IllegalArgumentException` fırlatır (try/catch ile, dosyanın çerçevesiz test üslubunda).

`javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` çalıştırıldı: 5 test de geçti ("all tests passed"). Commit/push yapılmadı.

Comment 1: done
Comment 2: done