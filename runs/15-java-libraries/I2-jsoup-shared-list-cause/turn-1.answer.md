## Finding

Kök neden **`Element.empty()`** (`src/main/java/org/jsoup/nodes/Element.java:1065-1072`) ile **paylaşılan statik boş liste** kesişiminde:

1. `Element` yapıcısı (`Element.java:85-91`) tembel ayırma yapar: `childNodes = EmptyNodeList` (`Element.java:52`'de `private static final NodeList EmptyNodeList = new NodeList(0)`). Çocuğu olmayan **her yeni Element aynı tek statik NodeList nesnesini işaret eder**; liste ilk çocuk eklenirken `ensureChildNodes()` içinde (`Element.java:111-116`) özel bir `new NodeList(4)` ile değiştirilir.
2. `Element.empty()` doğrudan `childNodes.clear()` çağırır; `ensureChildNodes()` disiplinine uymayan **tek mutatördür** (öteki tüm mutasyonlar `Node.java`'da `ensureChildNodes()` ile korunur). `Element.NodeList` `ArrayList`'i genişletir ve `clear()`'i override etmez; JDK'nın `ArrayList.clear()`'i **liste boşken bile `modCount++` yapar**.
3. Sonuç: çocuksuz Element'te `empty()` hiçbir çocuk koparmadan paylaşılan `EmptyNodeList`'in `modCount`'unu artırır.

**Neden başka elementleri de etkileyebilir:** `modCount` burada sıradan bir alan değil, çocuk-Element önbelleğinin doğrulama sinyalidir (`cachedChildren()` `Element.java:422-435`, karşılaştırma satır 430; `Node.replace` bu yüzden açıkça `incrementMod()` çağırır, `Node.java:586`). İki çocuksuz elementin `childNodes` alanları aynı nesneyi gösterdiğinden, birinin `empty()` çağrısı diğerinin listesinde hayalet bir "yapısal değişiklik" olarak görünür; ayrıca alan, kilitsiz artan statik paylaşılan duruma dönüşür. Bugün görünür işlevsel hata yoktur çünkü `childElementsList()` boyut 0'da önbelleğe uğramadan kısa devre yapar (`Element.java:405`) — yani latant bir tehlike.

## Goal

`empty()`, çocuksuz Element'te gerçek no-op olmalı (paylaşılan listenin hiçbir alanı değişmemeli); çocuklu Element'lerdeki davranış (çocukların ayrılması, modCount'un artarak önbelleğin invalidasyonu) korunmalı.

## Steps

1. `Element.empty()` içinde mutasyondan önce erken dönüş: `if (childNodeSize() == 0) return this;` — `clear()`'in boş listedeki tek etkisi modCount olduğundan davranış değişmez; `childNodes == EmptyNodeList` yerine boyut kontrolü tercih edildi ki eskiden çocuklu olup boşaltılmış elementlerde de anlamsız artış kalmasın (`childElementsList()`'in boyut-0 kısa devresiyle aynı stil).
2. Alternatif reddedildi: `ensureChildNodes().clear()` sentinel'i korurdu ama her çocuksuz `empty()`'de gereksiz `NodeList(4)` ayırıp tembel ayırma optimizasyonunu bozaracaktı.
3. Çağrı alanları kontrol edildi (etkisiz): `Node.addChildren` hızlı yolu `firstParent.empty()`'i yalnızca `childNodeSize() == children.length > 0` iken çağırır (`Node.java:640`), erken dönüş koluna girmez; `LeafNode.empty()` çocuk listesi tutmaz. Atıl kalan kod oluşmaz.

## Checks

- `src/test/java/org/jsoup/nodes/ElementTest.java`'ya (aynı paket, package-private alan erişimi) iki test: (a) iki çocuksuz element, birinde `empty()` → diğerinin `childNodes.modCount()` değişmez, `hasChildNodes()` false kalır; (b) regresyon: `<div><p>one</p></div>` → `empty()` sonrası `childNodeSize()==0`, `parent()` null, `modCount` artmış (önbellek invalidasyonu bozulmadı). Mevcut `childNodesAccessorDoesNotVivify` (ElementTest.java:2543) geçmeli.
- `mvn -X compile -B --file pom.xml` ve `mvn -X verify -B --file pom.xml`; public API değişmediğinden japicmp etkilenmez.

## Risks and open questions

- Ortamda komut çalıştırılamadığından `ArrayList.clear()`'in boş listede `modCount++` yaptığı bilgisi OpenJDK kaynak implementasyonuna dayanır; önerilen test bunu JDK'dan bağımsız olarak kanıtlar (düzeltme sonrası fark 0 beklenir). Gözle görülür işlevsel hata bugün yok; düzeltme paylaşılan-durum kirlenmesini kaldırır ve davranışsal fark yalnızca modCount gözlemidir (`ArrayList` modCount'u yayılmamış alan sayar).