## Kısa Cevap

Evet, muhtemelen eksikler var; ancak projenin test ağacında 57 test dosyası bulunduğu ve eldeki bağlam kısaltılmış durumda olduğu için hangi sınıfların gerçekten kapsandığını ancak test dizinini teker teker kontrol ederek kesinleştirebiliriz. Bu belirsizliği belirterek, bağlamdan doğrulanan noktalara göre eksiklistesi şöyle:

## Görünen koda göre test edilmesi gereken riskli alanlar

**1. Workspace geri yükleme mantığı — en kritik eksik adayı**

Seçim tablosunun state restore kodu, birim testi zorunlu kılan çok sayıda dal içeriyor:

- Satır şifresinin önce `input.password.enc` anahtarından `EncryptionUtils` ile **çözülmesi**, bulunamazsa düz metin `input.password.` anahtarına **düşülmesi** (legacy fallback — regresyona en açık nokta)
- Yalnızca `input.<i>` dosyası mevcut satırların geri yüklenmesi; `size` yoksa veya 0 ise tablonun boş kalması ve `PdfLoadRequest` event'inin **hiç broadcast edilmemesi**
- `pageSelection`, `pace` (step) ve `reverse` alanlarının doğru anahtarlarla ve doğru tiplerle (`Boolean.parseBoolean` dahil) set edilmesi
- Tüm satırlar eklendikten sonra event'in broadcast edilmesi

Bu dalların hiçbiri için bağlamda bir birim test kanıtı görünmüyor; özellikle şifre çözme + fallback birleşimi hem güvenlik hem veri kaybı açısından en riskli blok.

**2. Kaydırma davranışı (`dragScroll`)**

Scrollbar değerinin `0.0–1.0` arasına clamp edilmesi ve `getVerticalScrollbar()`'ın `null` döndürdüğü durumda NPE yaşanmaması test edilmeli. Bu mantık TestFX'e ihtiyaç duyulmadan saf mantık testi olarak çıkarılabilir.

**3. `hoverIndex` property'si**

Sürükleme sırasında doğru satır indeksini tuttuğunun doğrulanması.

## Dolaylı testler bu boşluğu kapatmıyor

`pdfsam-rotate` modülündeki `RotateSelectionPaneTest`, tabloyu dolaylı olarak kullanıyor (`apply` akışı, `ConversionException` durumunda `onError` çağrımı, sıfır sayfa seçiminde `addInput`'un hiç çağrılmaması). Bunlar değerli entegrasyon testleri, ama `pdfsam-ui-components` modülünün **kendi** birim testleri değil; tabloya özgü mantığı (restore, drag scroll, hover) kapsamıyor.

## Belirsizlik notu

Bağlamda ~34.800 karakter kesilmiş durumda; `SelectionTableRowDataTest` (sayfa aralığı ayrıştırma gibi) veya `SelectionTableTest` benzeri dosyalar kesilen bölümde yer alıyor olabilir. Bu yüzden "bu testler hiç yok" demek doğru olmaz — kesin karar için `pdfsam-ui-components/src/test/java/org/pdfsam/ui/components/selection/` altındaki dosyaların listelenmesi ve yukarıdaki dalların hangilerinin gerçekten kapsandığının kontrol edilmesi gerekir.

**Özet:** Öncelikli eksik adayı, şifreli/şifresiz şifre fallback'i ve boş-durum davranışını içeren workspace geri yükleme mantığının birim testleri; onu `dragScroll` sınır değerleri ve `hoverIndex` takip ediyor.