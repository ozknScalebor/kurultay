Merge aracındaki dosya tablosundan Size ve Last modified sütunlarını kaldırdım.

**Değişiklikler:**
1. `pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPane.java` — Kurucudaki sütun listesinden `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı; artık tabloda LoadingColumn, Name, Pages, Page ranges ve Selected pages sütunları var. Kullanılmayan `LongColumn` import'u da silindi. `apply()` mantığı (parametre üretimi) hiç dokunulmadan olduğu gibi bırakıldı — bu s