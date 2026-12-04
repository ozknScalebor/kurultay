## Rapor

### Bulgular
Uygulamadaki "dosya tablosu" yalnızca dört aracın çoklu seçim tablolarıdır: `SelectionTable` yalnızca `MultipleSelectionPane` içinde (MultipleSelectionPane.java:61) oluşturuluyor; bunu da yalnızca merge, rotate, extract ve alternate-mix seçim paneleri kullanıyor. Split/extract-by-bookmarks/backpages gibi araçlar tablo yerine `SingleSelectionPane` kullanır (tablo yok, bu yüzden kapsam dışı). Hiçbir test sütun sayısı üzerine kurulu değil, dolayısıyla yeni sütun mevcut testle