Önce ilgili dosyaları okuyorum.

Yapı net: `Kalem.adet()` var, `Siparis` içinde kalemler listesi tutuluyor. `toplam()` metodundaki stilde `toplamAdet()` ekliyorum ve test dosyasına da iki test ekliyorum.

Şimdi projenin test komutunu çalıştırıyorum:

Testler geçti. Test için oluşan `out` klasörünü temizliyorum:

`toplamAdet()` metodu eklendi.

- `src/siparis/Siparis.java`: Kalemlerin `adet()` değerlerini toplayan `toplamAdet()` eklendi (`toplam()` ile aynı stil, `int` döner). Boş siparişte 0 döner.
- `test/siparis/SiparisTest.java`: İki test eklendi — iki kalemlilik sipariş (2+1=3) ve boş sipariş (0).

Doğrulama: `javac -d out ... && java -cp out siparis.SiparisTest` — tüm 5 test geçti ("all tests passed"). Derleme çıktısı klasörü (`out`) temizlendi.