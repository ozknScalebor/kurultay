package fatura;

/** Basit testler (çerçeve yok): java -cp out fatura.FaturaTest */
public final class FaturaTest {
    public static void main(String[] args) {
        Fatura f = new Fatura(20);
        if (!f.aciklama().startsWith("Ödenecek")) throw new AssertionError("açýklama: " + f.aciklama());
        if (f.kdvDahil(0) != 0) throw new AssertionError("sýfýr tutar");
        System.out.println("tüm testler geçti");
    }
}
