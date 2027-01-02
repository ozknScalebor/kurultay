İki değişiklik de yapıldı. Şimdi projenin kendi komutuyla derleyip testleri çalıştırıyorum:

Derleme ve testler geçti. Oluşturduğum `out/` derleme çıktısını temizliyor ve dosyanın son halini kontrol ediyorum:

İki yorum da tamamlandı. Tek dosya değişti: `src/siparis/Kalem.java`.

- **Comment 1:** Yapıcıdaki `adet <= 0` kontrolünün hemen altına, aynı üslupta üst sınır eklendi: `if (adet > 1000) throw new IllegalArgumentException("quantity must not exceed 1000");`. "1000'den fazla" istendiği için 1000 hâlâ geçerli; mevcut testler (adet 1–2) etkilenmedi. Sabit (`MAX_ADET`) ve sınır testi eklemadım — sınıfta sabit kullanımı yok ve mevcut doğrulamaların hiçbiri için test yazılmamış; isterseniz onları da eklerim.
- **Comment 2:** `indirimTutari()`'na `tutar()` ile aynı biçimde tek cümlelik Javadoc eklendi: `/** The discount amount of the line, in lira. */`

`javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` ile derleme ve testler geçti ("all tests passed"); oluşturduğum geçici `out/` klasörünü sildim. Commit/push yapmadım.

Comment 1: done
Comment 2: done