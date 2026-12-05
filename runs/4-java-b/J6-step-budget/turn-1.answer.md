Rapor (keşif tamamlandı, kod değişikliği henüz yapılmadı — adım limiti dolduğu için mevcut durum bu):

**Bulunanlar**

- Araçların dosya tabloları tek bir bileşene çıkıyor: `SelectionTable` (pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/SelectionTable.java:117), onu da `MultipleSelectionPane` kuruyor (MultipleSelectionPane.java:61). `new SelectionTable(...)` projede yalnızca burada (ve testlerde) çağrılıyor.
- Sütunlar her aracın seçim panelinden `SelectionTableC