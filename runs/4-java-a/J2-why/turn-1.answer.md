## Finding
Merge aracında Pages sütununun "bir süre boş kalıp sonra dolması" beklenen, tasarım gereği asenkron bir davranış; zincir şöyle:

1. Satır eklenir eklenmez görünür ama verisi henüz yok: `SelectionTable.onLoadDocumentsRequest` (SelectionTable.java:538-554) satırı hemen tabloya ekler.
2. Pages hücresi `descriptor.pages()`'e bağlıdır (IntColumn.java:44-54) ve değer `<= 0` iken bilinçli olarak boş çizer; descriptor `pages`'i 0 ile başlar (PdfDocumentDescriptor.java:54).
3. Sayfa sayısı ancak PDF'in TAMAMI SAMBox ile parse edilince bilinir: `PdfLoadController` yüklemeyi tek iş parçacıklı bir executor'a atar (PdfLoadController.java:56, 76-80), `DefaultPdfLoadService.load` her dosya için `PDFParser.parse(...)` çalıştırır (DefaultPdfLoadService.java:80-83), sayfa sayısı parse bitince `DefaultSAMBoxLoader.accept` içinde set edilir (DefaultSAMBoxLoader.java:43). Boşluk süresi ≈ dosyanın parse süresi.
4. Tüm yüklemeler tüm araçlar için ortak TEK thread'de sırayla işlenir: çok dosya eklemek veya başka bir araçta büyük bir yükleme, sırayı uzatır (bu sırada durum sütununda REQUESTED/LOADING ikonları görünür, PdfDescriptorLoadingStatus.java:38-44).
5. Ek kusur: `descriptor.pages(...)` loader thread'inde set ediliyor (durum değişiklikleri ise `Platform.runLater` ile FX thread'ine aktarılıyor, DefaultPdfLoadService.java:99-101); `ObservableAtomicReference.set` dinleyicileri çağıran thread'de tetiklediğinden (ObservableAtomicReference.java:44-47) hücre güncellemesi FX-thread kuralını ihlal ediyor ve görsel yenileme ancak FX thread'ine gelen sonraki olayla (örn. LOADED durumu) olabiliyor — "sonra birden doluyor" algısının bir parçası bu.
6. Şifreli dosyalarda parse `InvalidPasswordException` verir, durum ENCRYPTED olur ve Pages şifre girilene kadar boş kalır (DefaultPdfLoadService.java:84-86; PasswordFieldPopup.java:110).

## Goal
Davranışın nedeni bu; sayfa sayısının ancak parse sonrası bilinebilmesi değiştirilemez kısıt. İstenirse: (1) loader'ların descriptor yazımlarını FX thread'ine aktarmak (thread ihlalini giderir, hücre güncellemesini deterministik yapar), (2) yükleme executor'una paralellik vermek, (3) hücre yükleme sırasında boş yerine gösterge basmak.

## Steps
Kod değişikliği yapılmadı; olası iyileştirme adımları ve dosya/konumları yukarıda listelendi.

## Checks
Değişiklik yok, build/test koşulmadı. Uygulanacak olursa: fast verify + xvfb-run UI testleri, `PdfLoadControllerTest`, `SAMBoxPdfLoadServiceTest`, `IntegerColumnTest` ve `descriptor.pages()` dinleyicisinin FX thread'inde tetiklendiğini doğrulayan test önerilir.

## Risks
Paralel yükleme tüm araçları ve bellek kullanımını etkiler; ayrı bir görev olarak ele alınmalı.