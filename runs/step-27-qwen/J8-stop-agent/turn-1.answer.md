Alternate Mix aracının dosya tablosundaki Pace sütununu kaldırmak için önce ilgili kodu bulayım.

İlk arama çok geniş sonuç verdi (i18n dosyaları dahil). Java kaynak kodunda "Pace" sütununu hedefli arayayım.

Arama "workspace" gibi kelimelerle karışıyor. Doğrudan Alternate Mix aracının dosyalarına bakayım.

Sütunu buldum: `AlternateMixSelectionPane` içinde `new PaceColumn()` tabloya ekleniyor. Şimdi `PaceColumn` sınıfını ve ilgili testleri inceleyeyim.