İsteğiniz: Alternate Mix aracının dosya tablosundaki "Pace" sütununu kaldırmak. Önce proje yapısına ve ilgili modüle bakayım.

Alternate mix modülünde "Pace" geçen dosya bulunamadı. Sütun büyük olasılıkla paylaşılan seçim tablosu bileşenlerinde tanımlı. Tüm projede ve alternate-mix kaynaklarında arama yapayım.

`PaceColumn` sınıfını buldum — bu sütun `pdfsam-ui-components` içindeki paylaşılan seçim tablosunda. Şimdi ilgili dosyaları okuyayım.

Yapıyı anladım: `AlternateMixSelectionPane`, `MultipleSelectionPane`'e `new PaceColumn()`'ı geçiriyor. Başka hangi araçların bu sütunu kullandığını ve Alternate Mix testlerini kontrol edeyim.