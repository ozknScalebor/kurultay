Hata doğrulandı ve düzeltildi. Kök neden: `Element.childNodes`, çocuksuz elementler arasında paylaşılan statik `EmptyNodeList` nesnesini gösteriyor; `Element.empty()` ise `childNodes.clear()`'ı koşulsuz çağırıyordu. JDK `ArrayList.clear()` liste boş olsa bile `modCount`'u artırdığı için (a) paylaşılan boş listenin modCount'u değişiyor (tüm çocuksuz elementleri etkiliyor) ve (b) elementin kendi, zaten boş listesi de gereksiz yere değişiyordu.

Değişiklik:
- `src/main/java/org/jsoup/nodes/Element.