## Finding

Kök neden **`Element.empty()`** içinde — `src/main/java/org/jsoup/nodes/Element.java:1065-1072`: metodun sonundaki koşulsuz `childNodes.clear()`. `ArrayList.clear()` (JDK'da `removeRange` üzerinden) liste boşken bile `modCount++` yapar.

Zincir:
1. Yeni yaratılan `Element`'te `childNodes` alanı (`Element.java:55`) kurucuda (`:87`) `private static final NodeList EmptyNodeList`'e (`:52`) bağlanır; özel `NodeList(4)` ancak `ensureChildNodes()` ile ilk çocuk eklenirken alınır (`:111-116`).
2. modCount liste *nesnesine* bağlıdır, elemente değil. Çocuksuz bir elementte `empty()` çağrısı, **sınıfça paylaşılan** statik listenin modCount'unu kalıcı olarak artırır — yani aynı `EmptyNodeList`'i paylaşan tüm diğer yeni/çocuksuz elementlerin gördüğü değer de değişir ("başka elementleri de etkileyebilir" kısmının açıklaması).
3. modCount, alt element önbelleğinin geçerlilik belirtecidir: `NodeList.modCount()` (`:2186`), `cachedChildren()`/`stashChildren()` (`:422-443`) ve `Node.replaceChild`'ın kasıtlı `incrementMod()`'u (`Node.java:586`). Paylaşılan sentinel üzerindeki bu artış, "modCount yalnızca bu elementin çocukları gerçekten değişince değişir" sözleşmesini bozar. Bugün önbellek yolu `childNodeSize() == 0` kısa devresiyle (`:405`) korunduğu için gözlemlenebilir hata yok; ama `EmptyNodeList` aynı zamanda `synchronized (childNodes)` ile kilit nesnesi olarak kullanıldığından (`:407`) bu, paylaşılan statik durumda kilitsiz bir mutasyon ve modCount'u karşılaştıran gelecekteki mantıklar için tuzaktır.
4. Boşken no-op olmak zaten projedeki desendir: `LeafNode.empty()` no-op (`LeafNode.java:130-132`), `childrenSize()`/`childElementsList()` aynı kısa devreyi kullanır (`Element.java:384, 405`).

## Goal

Çocuksuz `Element`'te `empty()` (ve onu çağıran `text(String)` `:1714`, `html(String)` `:2087`) paylaşılan `EmptyNodeList` üzerinde hiçbir mutasyon yapmamalı; modCount yalnızca gerçek çocuk değişiminde artmalı.

## Steps

1. `Element.empty()` (`Element.java:1065`) başına koruma: tercih edilen `if (childNodeSize() == 0) return this;` (paylaşılan sentinel'i ve kendi listesi zaten boş olan elementleri de kapsar; "değişiklik yoksa modCount değişmez" değişmezi tümüyle sağlanır). Minimal alternatif: `if (!hasChildNodes()) return this;`. Döngü ve `clear()` olduğu gibi kalır; çocuklu yolda davranış değişmez, çocuksuz elementte ayrılacak çocuk olmadığından sonuçlar aynıdır. Kullanılmayan kod bırakmaz.

## Checks

- Yeni test `src/test/java/org/jsoup/nodes/ElementTest.java`'da (paket-özel `childNodes` ve `NodeList.modCount()` erişilebilir): `new Element("div")` için `empty()` öncesi/sonrası `childNodes.modCount()` eşitliği, `childNodeSize() == 0` ve `hasChildNodes() == false` doğrulanır — bu test `childNodeSize() == 0` okumasını sabitler.
- Mevcut regresyonlar: `emptyDetachesChildren` (`:3263`), `emptyAndAddPreviousChild` (`:3282`), `emptyAndAddPreviousDescendant` (`:3294`).
- `mvn -X verify -B --file pom.xml`.

## Risks

- Gerçek risk yok; tek karar noktası koruma seçimidir (`childNodeSize() == 0` vs `!hasChildNodes()`), fark ikinci `empty()` çağrısında modCount artıp artmamasıdır.

Görev gereği kod değiştirilmedi; kök neden analizi ve düzeltme planı yukarıdadır.