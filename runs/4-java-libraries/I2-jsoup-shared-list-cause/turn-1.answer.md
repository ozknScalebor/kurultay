## Finding
**Kök neden — `src/main/java/org/jsoup/nodes/Element.java`:**
- `Element.EmptyNodeList` (Element.java:52) tek bir `static final NodeList` sentinel'i; her kurucu `childNodes = EmptyNodeList` atar (Element.java:87) ve yalnızca `ensureChildNodes()` gerçek listeyle değiştirir (Element.java:111-116). Çocuksu **her Element aynı liste nesnesini** paylaşır.
- Tüm mutasyon yolları (`appendChild` → Element.java:818-819; `replaceChild`/`removeChild` → Node.java:582,593) önce sentinel'i gerçek listeyle değiştirir. Tek istisna **`Element.empty()`** (Element.java:1065-1072): guard'sız doğrudan `childNodes.clear()` (Element.java:1070).
- JDK'da `ArrayList.clear()` **liste boşken bile** `modCount`'u artırır. Bu yüzden `new Element("div").empty()` sentinel'in modCount'unu 0→1 yapar; her çağrıda bir artar.

**Neden başka elementleri de etkileyebilir:** `modCount` bu projede önbellek geçersizleştirme sinyalidir — `cachedChildren()` karşılaştırması (Element.java:430, yazım :442) ve `Node.replaceChild`'ın açık `incrementMod()`'u (Node.java:586). Sentinel paylaşımlı olduğundan bir elementin `empty()`'si diğer tüm çocuksu elementlerin gözünde "liste değişti" izlenimi yaratır; `text(String)` (Element.java:1716) ve `html(String)` (Element.java:2088) da önce `empty()` çağırdığından sayaç sürekli kayar. Bugün pratik etki sınırlı çünkü `childElementsList()` `childNodeSize()==0`'da kısa devre yapıyor (Element.java:405) — ama sentinel'in modCount'una yaslanacak her kod için yanlış geçersizleme riski ve instance metodu üzerinden mutable static durum mutasyonu (modCount++ atomik değil) var. Doğru örüntü zaten `LeafNode.empty()`'de var: hiçbir şeye dokunmadan `return this` (LeafNode.java:130-132).

## Goal
`empty()` çocuk yokken childNodes listesinin modCount'una — özellikle paylaşılan sentinel'in — dokunmasın.

## Steps
1. **`Element.empty()` (Element.java:1065-1072):** başına `final int size = childNodes.size(); if (size == 0) return this;` ekle. `size == 0` bilinçli seçim: yalnızca `hasChildNodes()` guard'ı yetersiz — çocukları sonradan silinmiş elementin gerçek ama boş `NodeList`'inde de modCount artıyordu; "yapısal değişiklik yok" koşulunun kesin hali budur. `text()`/`html()` çağıranları otomatik düzelir; `ArrayList.clear()`'ı ezmek yerine mutasyonun sahibinde düzeltmek `LeafNode.empty()` ile tutarlı.
2. **Test — `src/test/java/org/jsoup/nodes/ElementTest.java`** (aynı paket; package-private `childNodes` ve `NodeList.modCount()` erişilebilir): `int mc = el.childNodes.modCount(); el.empty(); assertEquals(mc, el.childNodes.modCount());` — sabit 0 ile değil çağrı öncesi değerle karşılaştır (sentinel JVM genelinde paylaşımlı, başka testler kaydırmış olabilir; pinlenen anlam "artış olmaz"). İkinci bir elementin önce/sonra aynı değeri görmesi de doğrulanır. Mevcut `emptyDetachesChildren` (:3263) vb. yeşil kalmalı.
3. Bağlantılı temizlik gerekmüyor: `cachedChildren()`/`incrementMod()` ve çağrılar olduğu gibi kalır; sentinel kaldırılmaz (hot path).

## Checks
- `mvn -X verify -B --file pom.xml` (taban + overlay derlemesi, testler, Animal Sniffer, japicmp). Public imza/davranış değişmiyor; çocuk varken detach+clear aynı, tek fark boş-liste durumunda modCount artmaması.

## Risks and open questions
- Yok denecek kadar az: tek gözlemlenen fark boş-liste durumunda modCount'un artmamasıdır; istenen davranış tam olarak bu. (Plan amaçlı analiz; kod değişikliği yapılmadı.)