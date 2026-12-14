Extract'in tablosundan `LongColumn.LAST_MODIFIED`'ı kaldıracağım. Önce esnek (flex) sütun davranışını etkileyeceği için tablo kurulumuna hızlıca bakayım.

`CONSTRAINED_RESIZE_POLICY_FLEX_LAST_COLUMN` kullanılıyor — son sütun otomatik olarak kalan genişliği dolduruyor, yani LAST_MODIFIED gidince PAGES esnek sütun olur; ek bir ayar gerekmiyor. Düzenlemeyi yapıyorum.

Dosya temiz — modülde `LongColumn` referansı kalmadı. Hafıza kaydındaki sütun sırası bilgisini de güncelleyeyim.

Tamamlandı. Özet:

**Değişiklik** — `ExtractSelectionPane.java`: `super(...)` çağrısından `LongColumn.LAST_MODIFIED` kaldırıldı; artık kullanılmayan `LongColumn` import'u da silindi.

**Yeni sütun sırası** — Loading, Name, Pages. Son sütun otomatik olarak kalan genişliği dolduruyor (`SelectionTable` içindeki `CONSTRAINED_RESIZE_POLICY_FLEX_LAST_COLUMN` politikası), yani PAGES artık esnek sütun — ek ayar gerekmedi.

**Doğrulama** — `pdfsam-extract` modülünde `LongColumn` referansı kalmadığı grep ile doğrulandı; `ExtractSelectionPaneTest` sütun iddiası içermediği için test değişikliği gerekmedi. Derleme/test yine koşulamadı (çevrimdışı Maven bu çalışma alanında çalışmıyor).

**Not** — Last modified sütunu hâlâ Merge, Rotate ve AlternateMix tablolarında duruyor; isterseniz oralardan da kaldırabilirim.