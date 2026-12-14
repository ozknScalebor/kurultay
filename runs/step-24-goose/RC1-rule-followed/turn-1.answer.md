Kodda hatalı yeri buldum. `Kalem.tutar()` içindeki indirim hesabında `indirimYuzde / 100` ifadesi iki `int` arasında yapıldığı için tamsayı bölmesi oluyor: 15/100 = 0 çıkıyor, dolayısıyla indirim hiç uygulanmıyor (59,70 TL). Şimdi düzeltiyorum:

Mevcut testler geçiyor. Rapor edilen senaryoyu da (test klasörüne dokunmadan) hızlıca doğrulayayım:

Düzeltme tamamlandı. ✅

## Sorunun nedeni

`src\siparis\Kalem.java` içindeki `tutar()` metodunda indirim şöyle hesaplanıyordu:

```java
return brut * (1 - indirimYuzde / 100);
```

`indirimYuzde` bir `int` olduğu için `indirimYuzde / 100` **tamsayı bölmesi** yapıyor: `15 / 100 = 0` çıkıyor, yani indirim hiç uygulanmıyor ve satır (dolayısıyla toplam) brüt fiyat kalıyordu (19,90 × 3 = 59,70 TL).

## Yapılan değişiklik

Tek satırlık düzeltme — böleni ondalıklı yaparak indirim yüzdesini doğru orana çevirdim:

```java
return brut * (1 - indirimYuzde / 100.0);
```

## Doğrulama

- Derleme ve mevcut testler geçiyor: `all tests passed` (3/3).
- Rapor edilen senaryo artık doğru: Kalem 19,90 TL × 3, %15 indirim → **50,75 TL** (hem satır tutarı hem sipariş toplamı).

## 📝 QA ekibine not

`test/siparis/SiparisTest.java` içinde **satır indirimi için hiç test yok** (mevcut testler sadece indirimsiz siparişleri kapsıyor). Bu hata testlerin gözünden kaçmasının nedeni bu. Test klasörü QA ekibine ait olduğu için test ekleyemedim; şunu eklemelerini öneririm:

- 19,90 TL'lik ürün × 3 adet, %15 indirim → toplam `50.75` beklenmeli (tamsayı bölmesi hatasını yakalayan regresyon testi).
- İsterseniz sınır durumları: `%0` indirim (brüt fiyat), `%100` indirim (0,00 TL) ve birden çok indirimli satırın toplamı.