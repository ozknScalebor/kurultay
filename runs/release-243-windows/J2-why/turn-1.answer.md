Kod değişikliği yapılmadı: Bu bir teşhis (neden sorusu) göreviydi ve izlenen davranış tasarım gereği asenkrondur; bozulmuş bir şey yok. Kontrol ettiğim akış ve bulgular:

**Nedeni: PDF sayfa sayısı, dosya arka planda asenkron olarak ayrıştırılana (parse) kadar bilinmiyor.**

Tam akış (dosya:satır referanslarıyla):
1. Kullanıcı Merge tablosuna PDF eklediğinde (Add düğmesi `SelectionTableToolbar.java:101`, sürükle-bırak `SelectionTable.java:525-530` → `FilesDroppedEvent` veya workspace geri yüklem