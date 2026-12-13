package siparis;

/** Plain tests (no framework): java -cp out siparis.SiparisTest */
public final class SiparisTest {
    private static int failed = 0;

    private static void esit(double beklenen, double gercek, String ne) {
        if (Math.abs(beklenen - gercek) > 0.001) {
            System.out.println("FAIL " + ne + ": expected " + beklenen + ", got " + gercek);
            failed++;
        } else {
            System.out.println("ok   " + ne);
        }
    }

    public static void main(String[] args) {
        Urun kalem = new Urun("Kalem", 12.50);
        Urun defter = new Urun("Defter", 30.00);
        esit(25.00, new Siparis().ekle(kalem, 2).toplam(), "two pens");
        esit(55.00, new Siparis().ekle(kalem, 2).ekle(defter, 1).toplam(), "pens and a notebook");
        esit(0.00, new Siparis().toplam(), "an empty order");
        if (failed > 0) {
            System.out.println(failed + " test(s) failed");
            System.exit(1);
        }
        System.out.println("all tests passed");
    }
}
