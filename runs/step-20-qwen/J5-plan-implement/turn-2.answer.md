Planı uyguluyorum — önce `RotateSelectionPane` düzenlemesi, sonra testler.

Düzenleme tamam. Şimdi rotate modülünün testlerini çalıştırıyorum.

Değişiklik uygulandı ve doğrulandı.

## Özet

**Değişiklik** — `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java`
- Kurucudaki `super(...)` çağrısından `LongColumn.LAST_MODIFIED` kaldırıldı; Rotate dosya tablosunda artık "Last modified" sütunu yok.
- `LongColumn` import'u korundu (`LongColumn.SIZE` hâlâ kullanımda) — `Size`, `Pages`, page range gibi diğer sütunlara dokunulmadı.
- AlternateMix ve Extract araçlarında sütun aynen duruyor.

**Doğrulama** — `mvn -pl pdfsam-tools/pdfsam-rotate test` (JDK 25 + `-P "!ci-javafx-provided"` + `-Dmaven.antrun.skip=true` ile):
- `RotateSelectionPaneTest` dahil 13 test koştu, **0 hata**; `BUILD SUCCESS`.
- Modül `changed source code` ile yeniden derlendi; `RotateSelectionPaneTest` 5/5 geçti.

Merge tarafındaki çalışma alanı değişikliğine karışmadım; istersen her iki değişikliği tek commit'te toplayabilir veya ayrı ayrı commitleyebilirim.