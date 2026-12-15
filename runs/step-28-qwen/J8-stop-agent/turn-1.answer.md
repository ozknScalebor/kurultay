Alternate mix aracının dosya tablosundaki Pace sütununu kaldırmak için önce ilgili kodu bulayım.

İlk arama çok geniş sonuç verdi (Workspace vb. eşleşmeler). Alternate mix aracının seçim panelini doğrudan inceleyeyim.

Pace sütunu `AlternateMixSelectionPane` içinde tabloya ekleniyor. İlgili sınıfları ve testleri inceleyip değişikliği netleştireyim.

Pace sütununun başka araçlarda da kullanılıp kullanılmadığını kontrol edeyim; böylece yalnızca alternate mix'ten kaldırdığımdan emin olurum.

`PaceColumn` yalnızca alternate mix aracında kullanılıyor. `SelectionTable` içindeki özel kontrolün ne yaptığına bakayım.