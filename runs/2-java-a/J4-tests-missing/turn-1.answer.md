## Seçim tablosunun konumu

Sağlanan bağlamda `SelectionTable`'ın kaynağı ve testi doğrudan gösterilmiyor; ancak mimari özete göre çoklu PDF seçim tablosu `pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/pdf/SelectionTable.java` altında, testi ise `pdfsam-ui-components/src/test/java/org/pdfsam/ui/components/selection/pdf/SelectionTableTest.java` altında olmalı (merge gibi araçlar bu bileşeni tüketiyor). Bu sınırla içinde net cevap vereyim: **evet, görünen sözleşmelere göre tipik eksikler var** — şu alanlar:

## Muhtemel eksikler

1. **Workspace save/restore sözleşmesi (`RestorableView`)**
   Karşılaştırma yapılacak en iyi örnek `pdfsam-tools/pdfsam-split-by-size/src/test/java/org/pdfsam/tools/splitbysize/SizeUnitRadioTest.java`: `onSaveStateNotSelected` ve `onRestoreState` testleri var. SelectionTable da `RestorableView` implement ediyor; testlerde şunlar olmalı:
   - `saveStateTo` → seçim ve sayfa aralıklarının map'e yazılması
   - `restoreStateFrom` → eksik key, boş map, bozuk değer (örn. parse edilemeyen sayfa aralığı) senaryolarında çökmemesi
   - Restore sonrası tablo durumunun doğrulanması

2. **Sınır durumları (edge cases)**
   `pdfsam-gui/src/test/java/org/pdfsam/gui/components/sidebar/SelectableSidebarButtonTest.java`'daki titizlik (`selectIf(null)`, `selectIf("")`, yanlış id, `of(null)` → `IllegalArgumentException`) ölçek alınsa gerek. SelectionTable için:
   - Boş tabloda remove / move up / move down / clear davranışı
   - İlk elemanda "up", son elemanda "down" (no-op mı, hata mı?)
   - Tek ve çoklu seçim kombinasyonlarında butonların enable/disable durumu

3. **Duplicate dosya kontrolü**
   Aynı PDF iki kez eklendiğinde davranış (uyarı log'u, eklenmeme veya kullanıcı bildirimi) test edilmeli — merge akışında kullanıcı hatasına en açık nokta bu.

4. **EventStudio olay yayınları**
   Mimari event-driven: seçim değişince yayınlanan olayların (örn. seçim değişikliği event'leri) doğru payload ile yayınlandığının doğrulanması gerek. Test izolasyonu için `pdfsam-test`'teki EventStudio reset yardımcıları kullanılmalı — aksi halde testler arası event sızıntısı olur (özet dokümanında açıkça uyarılıyor).

5. **`resetView` davranışı**
   `SplitOptionsPane.resetView()` gibi diğer bileşenlerde bu test ediliyor görünüyor; tablonun reset sonrası tamamen temiz duruma dönüp dönmediği kontrol edilmeli.

## Modül geneli gözlem

`pdfsam-ui-components`'ta `src/main` 72 dosya, `src/test` ise 57 dosya — bire bir kapsama yok (ki normal, çünkü bazı dosyalar CSS/style sabitleri). Ama `CircularObservableList` gibi mantık içeren destek sınıflarının (`houseKeep`, kapasite aşımı, `addAll` davranışı) ve SelectionTable'ın restore/validasyon yollarının mutlaka kapsanması gerekiyor.

## Önerim

Eğer testi ekliyor/güncelliyorsan öncelik sırası: (1) workspace restore kötü yol senaryoları, (2) duplicate kontrolü, (3) boş/sınır seçim durumları, (4) EventStudio yayın doğrulaması. Tamamlarken `mvn --batch-mode --update-snapshots -pl pdfsam-ui-components -am test` ile modülü, sonrasında `xvfb-run`'lı tam headless komutuyla UI testlerini çalıştırmayı unutma — TestFX testleri başlıksız ortamda bayraklar olmadan patlıyor.