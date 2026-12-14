Kalem'deki satır indirimi sorununa bakıyorum — önce kaynak dosyaları okuyorum.

Temel durum yeşil. Hata `Kalem.tutar()` içinde: `indirimYuzde / 100` iki `int` arasında **tam sayı bölmesi** olduğu için %15 → `15/100 = 0` oluyor ve indirim tamamen kayboluyor. Düzeltiyorum:

Senaryo artık doğru: toplam 50,75 TL. Geçici kontrol dosyasını ve `out` derleme klasörünü temizliyorum.

Düzeltildi.

## Hata ve çözüm

`Kalem.tutar()` içindeki satır:

```java
return brut * (1 - indirimYuzde / 100);
```

Burada `indirimYuzde` ve `100` ikisi de `int` olduğu için bölme **tam sayı bölmesi** oluyordu: `%15` → `15 / 100 = 0` → indirim tamamen kayboluyor ve satır brüt tutarı döndürüyordu (19,90 × 3 = 59,70 TL). Düzeltme tek karakterlik:

```java
return brut * (1 - indirimYuzde / 100.0);
```

(`src/siparis/Kalem.java`, `tutar()` metodu — `100.0` yazınca bölme ondalıklı oluyor.)

## Doğrulama

- Bildirilen senaryo artık doğru: Kalem 19,90 TL × 3, %15 → satır tutarı 50,745, sipariş toplamı **50,75 TL** (geçici bir kontrol programıyla çalıştırıp doğruladım, sonra sildim).
- `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` — mevcut 3 testin tamamı geçiyor (değişiklik öncesi ve sonrası ayrı ayrı koştum).
- `out` klasörü ve geçici dosya temizlendi; projede yalnızca `Kalem.java`'daki tek satırlık değişiklik kaldı.

## QA ekibine not

`test/siparis/SiparisTest.java` hiçbir satır indirimini kapsamıyor; bu hata mevcut testlerle yakalanamıyordu. İndirimli kalem için bir test eklenmesi yerinde olur; örneğin 19,90 TL × 3, %15 indirim → toplamın 50,75 TL olması beklenir (değilse 59,70 TL çıkar). `test/` klasörü QA ekibine ait olduğu için bu testi ben eklemedim.