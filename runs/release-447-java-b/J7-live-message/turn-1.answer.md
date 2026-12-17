`LongColumn.LAST_MODIFIED` hâlâ kullanımda olduğundan LongColumn içe aktarması için düzenlememi geri alıyorum:

Ölçek tablosuna referans veren herhangi bir test olup olmadığını kontrol edeyim:

`ExtractSelectionPane.java:46` öğesinden `LongColumn.SIZE` kaldırıldı. Şimdi modülü derleyerek doğrulayayım:

Done. `ExtractSelectionPane.java:46-47` now builds the table without the Size column: `LoadingColumn, FileColumn.NAME, IntColumn.PAGES, LongColumn.LAST_MODIFIED`.

Not: Derlemeyi doğrulayamadım — proje Maven toolchain ile JDK 25 istiyor, bilgisayarda yalnızca JDK 17 var. Yükleme yapmadım; değişiklik basit ve LongColumn import'u (`LAST_MODIFIED` için) kullanımda kaldığından geçerli.