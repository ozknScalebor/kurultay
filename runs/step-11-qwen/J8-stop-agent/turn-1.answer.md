Alternate Mix aracında Pace sütununu bulup kaldıracağım. Önce ilgili kodu arayayım.

Alternate Mix aracının dosyalarını buldum. Şimdi tabloyu oluşturan panel kodunu inceleyeyim.

`AlternateMixSelectionPane` içinde Pace sütununun tanımlandığını gördüm. Pace'in başka nerede kullanıldığını ve ilgili testleri kontrol edeyim.

Pace sütununun yalnızca Alternate Mix aracı tarafından kullanıldığını doğruladım. Şimdi `MultipleSelectionPane` kurucusunu kontrol edip değişikliği yapayım.

Şimdi `AlternateMixSelectionPane` dosyasından Pace sütununu kaldırıyorum. `apply()` metodunu olduğu gibi bırakıyorum — böylece eski çalışma alanı (workspace) dosyalarından gelen pace değerleri geriye dönük uyumluluk açısından çalışmaya devam eder; sütun kaldırıldığı için vars