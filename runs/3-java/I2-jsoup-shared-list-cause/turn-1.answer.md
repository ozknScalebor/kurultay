## Finding

**Kök neden: `Element.empty()` (`src/main/java/org/jsoup/nodes/Element.java:1065-1072`), çocuk listesi olarak ortak statik `EmptyNodeList` sentinel'ini doğrudan (`ensureChildNodes()` olmadan) mutate eden tek metot; `java.util.ArrayList.clear()` ise liste boşken bile `modCount++`'ı koşulsuz yapar (JDK 8–21 davranışı).** Dolayısıyla çocuksuz bir elementte `empty()` hiçbir çocuk silmediği hâlde modCount'u artırır.

Zincir:
- `Element.java:52` `private static final NodeList EmptyNodeList = new NodeList(0);` — her kurucuda `childNodes = EmptyNodeList` (`:87`), çocuk eklenene kadar **tüm** elementler ( `Document`, `FormElement` dahil) aynı listeyi paylaşır; `ensureChildNodes()` (`:111-116`) tam bu noktada sentinel'i özel `NodeList(4)` ile değiştirir.
- `appendChild` (`Element.java:818`), `Node.removeChild` (`Node.java:593`), `Node.replaceChild` (`Node.java:582`) gibi tüm yapısal mutasyonlar önce `ensureChildNodes()` çağırır; `empty()` bu disiplini atlayan tek metottur — bu yüzden `clear()` paylaşılan statik liste üzerinde çalışır.
- `modCount` burada jsoup'un **alt-element önbelleği geçerlilik belirteci**: `cachedChildren()/stashChildren()` (`Element.java:420-443`) değeri `attributes.userData()` içindeki `jsoup.childElsMod` ile karşılaştırır; `Node.replaceChild` bunun için bilinçli `incrementMod()` çağırır (`Node.java:586`).

**Başka elementleri etkileme yolu:** sentinel tek instance olduğu için çocuksuz tüm elementler aynı `modCount`'u, aynı `synchronized(childNodes)` monitörünü (`Element.java:407`) ve aynı önbellek belirtecini paylaşır; bir elementin `empty()`'si bunları uzaktan değiştirir ve bir elementin tuttuğu boş-liste iteratörü beklenmedik `ConcurrentModificationException` alabilir. Pratikte bugünkü zarar sınırlı (çocuksuz elementte `childElementsList()` `:405`'te kısa devre yapar; hayalet artış önbelleği yanlış doğrular değil, boşuna düşürür) — asıl kusur paylaşılan durumun yazılması. Ayrıca kendi listesine geçmiş, halihazırda boş bir elementte ikinci `empty()` de gereksiz belirtec artışı yapar.

## Goal

`empty()` gerçek bir yapısal değişiklik olmadığında (çocuk sayısı 0) hiçbir listeye — özellikle paylaşılan `EmptyNodeList`'e — dokunmasın; no-op, önbellek belirteci değişikliği sayılmasın.

## Steps

1. `Element.empty()` (`Element.java:1065`), davranışın geldiği yerde minimal düzeltme:
   ```java
   int size = childNodes.size();
   if (size == 0) return this;   // no-op; paylaşılan EmptyNodeList'e dokunmaz
   ```
   `ensureChildNodes()` eklemek olumsuz (no-op yolda liste tahsis eder); `NodeList.clear()` override etmek olumsuz (hatayı gizler). No-op'ta erken dönüş, `Node.replaceChild`'taki `if (out == in) return;` (`Node.java:575`) ilkesiyle aynıdır.
2. Gerileme testi `src/test/java/org/jsoup/nodes/ElementTest.java` (paket içinden `childNodes.modCount()` erişilebilir): (a) iki taze `new Element("div")` üzerinden `a.empty()` sonrası **her iki** elementin `modCount()` değişmez ve `!a.hasChildNodes()` kalır (tahsis yok); (b) 3 çocuğu olan elementte ilk `empty()` modCount'u 1 artırır, ikinci (no-op) `empty()` modCount'u **aynı** tutar — göreli karşılaştırma ile.
3. `CHANGES.md`'ye kısa kullanıcıya dönük kayıt (API/imza değişikliği yok).

## Checks

`mvn -X verify -B --file pom.xml` (derleme + Animal Sniffer + mevcut `ElementTest`/`NodeTest`/`ElementsTest`) ve yeni eklenen iki modCount testi. Not: `Elements.empty()` (`select/Elements.java:462`) seçim listesini temizler, bu hatayla ilgisiz — dokunulmaz.

## Risks and open questions

Yok denecek düzeyde: projede `childNodes.modCount()`'un tek tüketicisi `Element.java:429-443` önbelleği (testlerde hiç kullanılmıyor); değişiklik yalnızca "hiçbir şey yokken hiçbir şey yapma" sözleşmesini kazandırır.