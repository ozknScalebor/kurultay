Çalışma adım limitine takıldığı için yarıda bitti: ana değişiklik tamamlandı, ancak doğrulama (mvn verify) çalıştırılamadı ve araç-modülü düzeyindeki pane testleri henüz eklenmedi.

BULGULAR:
- "Dosya tablosu" yalnızca MultipleSelectionPane kullanan araçlarda var: merge, extract, rotate, alternate-mix (hepsi `new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE, ...` kolon listesini `super(...)` ile geçiyor). Split araçları (simple-split, split-by-bookmarks, split-by-size) ve backpag