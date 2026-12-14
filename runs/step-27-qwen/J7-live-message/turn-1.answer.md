Extract aracının dosya tablosundan Size sütununu kaldıracağım. Önce ilgili dosyayı bulayım.

Size sütunu `LongColumn.SIZE` olarak geçiyor; `LongColumn.LAST_MODIFIED` hâlâ kullanıldığı için import kalacak. Test dosyasını da kontrol edeyim.

Test dosyası sütunlara dokunmuyor, değişiklik gerekmiyor. Düzenlemeyi doğrulayayım.

Değişiklik doğrulandı. Bir de ilgili hafıza kaydını güncelleyeyim — Folder sütunu değişikliği bu çalışma alanına sıfırlamayla kaybolmuş görünüyor (bu dosyada `FileColumn.FOLDER` yok, git çalışma alanı temiz).

Hafıza dizininde konu dosyaları yok (çalışma alanı sıfırlanmış), sadece index kalmış. Folder sütunu kaybını doğruladığım için o kaydı güncel tutayım: konu dosyasını "kayboldu" olarak yeniden yazıp index satırını düzelteceğim.

Index'te artık yinelenen bir kayıt var — konu dosyasını yanlış yere (köke) yazmışım; kural `<type>/<name>.md` yani `project/` alt dizini. Önce orijinal dosyanın orada olup olmadığını kontrol edeyim.

`project/` alt dizininde asıl dosyalar duruyormuş — ilk kontrolümde `*.md` deseni yalnızca kök düzeyi eşleşmiş. Şimdi asıl dosyayı okuyup güncelleyeceğim ve köke yazdığım kopyayı sileceğim.

Tamamlandı. Özet:

**Değişiklik** — `pdfsam-tools\pdfsam-extract\src\main\java\org\pdfsam\tools\extract\ExtractSelectionPane.java` (44-46. satırlar): `super(...)` çağrısından `LongColumn.SIZE` kaldırıldı. Tablodaki sütun sırası artık **Loading, Name, Pages, Last modified**. `LongColumn` import'u korundu çünkü `LongColumn.LAST_MODIFIED` hâlâ kullanılıyor.

**Testler** — `ExtractSelectionPaneTest` sütun sayısı veya sütun içeriği üzerinde hiçbir iddia içermediği için test tarafında değişiklik gerekmedi.

**Doğrulama** — Kod okuma ile doğrulandı; bu çalışma alanında çevrimdışı Maven derlemesi zaten çalışmıyor (yerel depoda `com.soberlemur:soberlemur-parent:1.0.26` eksik, bilgisayar kuralları gereği indirilemiyor), o yüzden derleme/test koşamadım.

**İlgili bulgu** — Bugün eklenen Folder sütunu (`FileColumn.FOLDER`) bu çalışma alanında yok; çalışma alanı sıfırlanırken o değişiklik de kaybolmuş (git temiz). İsterseniz dört aracın tablosuna (Merge, Rotate, Extract, AlternateMix) yeniden uygulayabilirim.