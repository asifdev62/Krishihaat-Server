import { randomBytes, scrypt } from "node:crypto";
import dotenv from "dotenv";
import mongoose, { Types } from "mongoose";
import { connectDatabase, disconnectDatabase } from "../config/database.js";
import { BatchModel, type BatchStatus } from "../modules/batch/batch.model.js";
import { CropModel, type CropCategory } from "../modules/crop/crop.model.js";
import { OrderModel } from "../modules/order/order.model.js";
import { PaymentModel } from "../modules/payment/payment.model.js";
import {
  UserModel,
  type UserRole,
} from "../modules/user/user.model.js";

dotenv.config({ quiet: true });

// ---------------------------------------------------------------------------
// Demo credentials (override with SEED_* environment variables when needed)
// ---------------------------------------------------------------------------
const DEFAULT_ADMIN_PASSWORD = "Admin@1234";
const DEFAULT_OPERATOR_PASSWORD = "Operator@1234";
const DEFAULT_BUYER_PASSWORD = "Buyer@1234";

function envValue(name: string, fallback: string): string {
  const value = process.env[name]?.trim();
  return value && value.length > 0 ? value : fallback;
}

// ---------------------------------------------------------------------------
// Better Auth compatible scrypt password hashing
// (matches @better-auth/utils/password used by the Next.js frontend)
// ---------------------------------------------------------------------------
const SCRYPT_N = 16384;
const SCRYPT_R = 16;
const SCRYPT_P = 1;
const SCRYPT_KEY_LENGTH = 64;

function derivePasswordKey(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password.normalize("NFKC"),
      salt,
      SCRYPT_KEY_LENGTH,
      {
        N: SCRYPT_N,
        r: SCRYPT_R,
        p: SCRYPT_P,
        maxmem: 128 * SCRYPT_N * SCRYPT_R * 2,
      },
      (error, key) => {
        if (error) {
          reject(error);
          return;
        }

        resolve(key);
      }
    );
  });
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const key = await derivePasswordKey(password, salt);
  return `${salt}:${key.toString("hex")}`;
}

// ---------------------------------------------------------------------------
// Date helpers
// ---------------------------------------------------------------------------
function now(): Date {
  return new Date();
}

function daysFromNow(days: number): Date {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

function addHours(date: Date, hours: number): Date {
  return new Date(date.getTime() + hours * 60 * 60 * 1000);
}

// ---------------------------------------------------------------------------
// Seed definitions
// ---------------------------------------------------------------------------
type SeedUser = {
  key: string;
  name: string;
  email: string;
  password: string;
  role: UserRole;
  isVerified: boolean;
  phone: string;
  district: string;
  address: string;
  farmName: string;
  image: string | null;
};

const seedUsers: SeedUser[] = [
  {
    key: "admin",
    name: "KrishiHaat Admin",
    email: envValue("SEED_ADMIN_EMAIL", "admin@krishihaat.com").toLowerCase(),
    password: envValue("SEED_ADMIN_PASSWORD", DEFAULT_ADMIN_PASSWORD),
    role: "admin",
    isVerified: true,
    phone: "01712345000",
    district: "Dhaka",
    address: "House 18, Road 11, Gulshan 2, Dhaka",
    farmName: "",
    image: null,
  },
  {
    key: "operator1",
    name: "Rafiqul Islam",
    email: envValue("SEED_OPERATOR_EMAIL", "operator@krishihaat.com").toLowerCase(),
    password: envValue("SEED_OPERATOR_PASSWORD", DEFAULT_OPERATOR_PASSWORD),
    role: "operator",
    isVerified: true,
    phone: "01712345001",
    district: "Rajshahi",
    address: "Bagha Bazar, Rajshahi",
    farmName: "Rajshahi Mango Growers Cooperative",
    image: null,
  },
  {
    key: "operator2",
    name: "Farzana Akter",
    email: envValue("SEED_OPERATOR2_EMAIL", "operator2@krishihaat.com").toLowerCase(),
    password: envValue("SEED_OPERATOR2_PASSWORD", DEFAULT_OPERATOR_PASSWORD),
    role: "operator",
    isVerified: true,
    phone: "01712345002",
    district: "Sylhet",
    address: "Jaflong Road, Sylhet",
    farmName: "Sylhet Hills Farmer Group",
    image: null,
  },
  {
    key: "operator3",
    name: "Kamal Hossain",
    email: envValue("SEED_OPERATOR3_EMAIL", "operator3@krishihaat.com").toLowerCase(),
    password: envValue("SEED_OPERATOR3_PASSWORD", DEFAULT_OPERATOR_PASSWORD),
    role: "operator",
    isVerified: true,
    phone: "01712345003",
    district: "Barishal",
    address: "Nathullabad, Barishal",
    farmName: "Barishal River Fresh Cooperative",
    image: null,
  },
  {
    key: "operator4",
    name: "Shahidul Haque",
    email: envValue("SEED_OPERATOR4_EMAIL", "operator4@krishihaat.com").toLowerCase(),
    password: envValue("SEED_OPERATOR4_PASSWORD", DEFAULT_OPERATOR_PASSWORD),
    role: "operator",
    isVerified: true,
    phone: "01712345004",
    district: "Bogura",
    address: "Sherpur Upazila, Bogura",
    farmName: "Bogura Agro Farmers Group",
    image: null,
  },
  {
    key: "operatorPending",
    name: "Nasir Uddin",
    email: envValue("SEED_OPERATOR5_EMAIL", "operator5@krishihaat.com").toLowerCase(),
    password: envValue("SEED_OPERATOR5_PASSWORD", DEFAULT_OPERATOR_PASSWORD),
    role: "operator",
    isVerified: false,
    phone: "01712345005",
    district: "Khulna",
    address: "Sonadanga, Khulna",
    farmName: "Khulna Fresh Growers",
    image: null,
  },
  {
    key: "buyer1",
    name: "Ayesha Rahman",
    email: envValue("SEED_USER_EMAIL", "buyer@krishihaat.com").toLowerCase(),
    password: envValue("SEED_USER_PASSWORD", DEFAULT_BUYER_PASSWORD),
    role: "user",
    isVerified: false,
    phone: "01812345001",
    district: "Dhaka",
    address: "House 12, Road 5, Dhanmondi, Dhaka",
    farmName: "",
    image: null,
  },
  {
    key: "buyer2",
    name: "Tanvir Hasan",
    email: envValue("SEED_USER2_EMAIL", "buyer2@krishihaat.com").toLowerCase(),
    password: envValue("SEED_USER2_PASSWORD", DEFAULT_BUYER_PASSWORD),
    role: "user",
    isVerified: false,
    phone: "01812345002",
    district: "Chattogram",
    address: "Flat 4B, Agrabad, Chattogram",
    farmName: "",
    image: null,
  },
];

type SeedCrop = {
  name: string;
  category: CropCategory;
  season: string;
  description: string;
  image: string;
};

const unsplash = (id: string): string =>
  `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=1200&q=80`;

const seedCrops: SeedCrop[] = [
  {
    name: "Himsagar Mango",
    category: "Fruit",
    season: "Summer (May–June)",
    description:
      "Rajshahi's prized fibreless Himsagar mangoes, hand-picked at peak ripeness from mature orchard trees.",
    image: unsplash("1732472581875-89ff83f18439"),
  },
  {
    name: "Langra Mango",
    category: "Fruit",
    season: "Summer (June–July)",
    description:
      "Fragrant, juicy Langra mangoes with a rich sweet-tangy flavour, grown in Chapainawabganj orchards.",
    image: unsplash("1553279768-865429fa0078"),
  },
  {
    name: "Bombai Litchi",
    category: "Fruit",
    season: "Late spring (May–June)",
    description:
      "Plump, rose-scented litchis harvested fresh each morning and packed the same day for city buyers.",
    image: unsplash("1674041533747-17ad0049acd1"),
  },
  {
    name: "Kataribhog Aromatic Rice",
    category: "Rice & Grain",
    season: "Year-round harvest",
    description:
      "Slender-grain aromatic rice grown by smallholder families, milled fresh and supplied in sealed sacks.",
    image: unsplash("1586201375761-83865001e31c"),
  },
  {
    name: "Wild Forest Honey",
    category: "Honey & Dairy",
    season: "Spring collection",
    description:
      "Raw, unfiltered wild honey collected sustainably by hill and mangrove farming families.",
    image: unsplash("1587049352851-8d4e89133924"),
  },
  {
    name: "Padma Hilsa",
    category: "Fish",
    season: "Monsoon (June–September)",
    description:
      "Silver hilsa caught fresh from the Padma–Meghna river system and iced immediately for delivery.",
    image:
      "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcRmJn9xCkQ9tCMMrSN-ltZuhCuBFNJiIoRabunvDvnqcw&s=10",
  },
  {
    name: "Bogura Potatoes",
    category: "Vegetable",
    season: "Winter (December–February)",
    description:
      "Firm, floury potatoes freshly dug from Bogura's sandy-loam soil and graded by size.",
    image: unsplash("1518977676601-b53f82aba655"),
  },
  {
    name: "Sylhet Green Chilli",
    category: "Spice",
    season: "Winter & spring",
    description:
      "Bright, medium-hot green chillies picked daily from Sylhet valley farms.",
    image:
      "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcRa79BnU3pdecxbjPJ_Vf7XO8AhYqZXy2aEe_h3doEn5A&s=10",
  },
  {
    name: "Fresh Brinjal",
    category: "Vegetable",
    season: "Year-round harvest",
    description:
      "Glossy, tender brinjals grown with minimal pesticide by cooperative farms in Barishal.",
    image:
      "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcQtdGIYtTiV3FSECDC87mcOcAvy2WCX0jNZ-Du9_cBwlg&s=10",
  },
  {
    name: "Wheat",
    category: "Rice & Grain",
    season: "Winter (March–April)",
    description:
      "Golden wheat grown in Rajshahi and Bogura fields, cleaned and bagged fresh for home and bakery use.",
    image:
      "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcT2SW2-IiOsYF-gJtYnseZIPsBQb-oVPy2nKOmD582Yqg&s=10",
  },
  {
    name: "Corn (Maize)",
    category: "Rice & Grain",
    season: "Winter & spring",
    description:
      "Sweet, tender corn cobs harvested from Bogura and Rajshahi farms, ideal for roasting, boiling, and animal feed.",
    image:
      "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcQXZHdXmMxzNJmrsJJnlWbFhxboHRqW40qgQL0MVHmKYw&s=10",
  },
  {
    name: "Deshi Tomato",
    category: "Vegetable",
    season: "Winter (November–February)",
    description:
      "Juicy, deep-red deshi tomatoes ripened on the vine and hand-picked for everyday cooking and salads.",
    image: unsplash("1592924357228-91a4daadcfea"),
  },
  {
    name: "Red Onion",
    category: "Vegetable",
    season: "Winter & spring",
    description:
      "Firm, flavourful red onions cured for long storage and graded by size for households and restaurants.",
    image: unsplash("1618512496248-a07fe83aa8cb"),
  },
  {
    name: "Country Garlic",
    category: "Vegetable",
    season: "Winter (December–February)",
    description:
      "Aromatic deshi garlic bulbs with tight papery skins, dug fresh from Bogura's alluvial soil.",
    image: unsplash("1540148426945-6cf22a6b2383"),
  },
  {
    name: "Snow Cauliflower",
    category: "Vegetable",
    season: "Winter (November–January)",
    description:
      "Compact white cauliflower heads with crisp leaves, harvested early morning from Bogura farms.",
    image:
      "https://thumb.wikimedia.org/wikipedia/commons/thumb/2/2f/Chou-fleur_02.jpg/1280px-Chou-fleur_02.jpg",
  },
  {
    name: "Winter Cabbage",
    category: "Vegetable",
    season: "Winter (November–February)",
    description:
      "Tight, sweet winter cabbage heads grown with care in Bogura and packed in ventilated crates.",
    image: unsplash("1594282486552-05b4d80fbb9f"),
  },
  {
    name: "Sweet Carrot",
    category: "Vegetable",
    season: "Winter (December–February)",
    description:
      "Crunchy orange carrots pulled fresh from sandy soil, sweet and tender for salads, juices, and cooking.",
    image: unsplash("1598170845058-32b9d6a5da37"),
  },
  {
    name: "Palong Shak (Spinach)",
    category: "Vegetable",
    season: "Winter & spring",
    description:
      "Tender green palong shak bunches cut fresh each morning from Sylhet valley plots.",
    image: unsplash("1576045057995-568f588f82fb"),
  },
  {
    name: "Green Papaya",
    category: "Vegetable",
    season: "Year-round harvest",
    description:
      "Firm, mild green papayas ideal for curries, salads, and traditional Bangladeshi dishes.",
    image: unsplash("1517282009859-f000ec3b26fe"),
  },
  {
    name: "Thai Guava",
    category: "Fruit",
    season: "Monsoon & autumn",
    description:
      "Crunchy Thai guavas with pale green skin and sweet pink flesh, harvested from Barishal orchards.",
    image: unsplash("1536511132770-e5058c7e8c46"),
  },
  {
    name: "Sagor Banana",
    category: "Fruit",
    season: "Year-round harvest",
    description:
      "Naturally ripened Sagor bananas in hand-cut bunches, sweet and creamy from Barishal gardens.",
    image: unsplash("1603833665858-e61d17a86224"),
  },
  {
    name: "Honey Queen Pineapple",
    category: "Fruit",
    season: "Summer & monsoon",
    description:
      "Fragrant, golden Honey Queen pineapples grown on Sylhet hill slopes and cut at peak sweetness.",
    image: unsplash("1550258987-190a2d41a8ba"),
  },
  {
    name: "Riverbank Watermelon",
    category: "Fruit",
    season: "Summer (April–June)",
    description:
      "Sweet, crisp watermelons grown on Barishal's riverbanks and harvested at full ripeness.",
    image: unsplash("1587049352846-4a222e784d38"),
  },
  {
    name: "Elachi Lemon",
    category: "Fruit",
    season: "Year-round harvest",
    description:
      "Small, intensely fragrant Elachi lemons with thin skins, picked fresh from Sylhet homestead gardens.",
    image: unsplash("1590502593747-42a996133562"),
  },
  {
    name: "Deshi Jackfruit",
    category: "Fruit",
    season: "Summer (May–July)",
    description:
      "Aromatic deshi jackfruit with sweet golden bulbs, harvested from mature Sylhet homestead trees.",
    image:
      "https://thumb.wikimedia.org/wikipedia/commons/thumb/3/3b/The_jackfruit_is_holding_on_to_the_tree.jpg/1280px-The_jackfruit_is_holding_on_to_the_tree.jpg",
  },
  {
    name: "Amrapali Mango",
    category: "Fruit",
    season: "Summer (June–July)",
    description:
      "Deep-orange Amrapali mangoes with a rich, fibreless pulp, hand-picked from Rajshahi orchards.",
    image: unsplash("1601493700631-2b16ec4b4716"),
  },
  {
    name: "Padma Rui",
    category: "Fish",
    season: "Year-round harvest",
    description:
      "Fresh Padma rui with firm white flesh, caught from river ghats and iced immediately for market.",
    image:
      "https://thumb.wikimedia.org/wikipedia/commons/thumb/e/e0/Rohu_at_Giant_Hypermarket_Kota_Damansara_20230203_105829.jpg/1280px-Rohu_at_Giant_Hypermarket_Kota_Damansara_20230203_105829.jpg",
  },
  {
    name: "Padma Katla",
    category: "Fish",
    season: "Year-round harvest",
    description:
      "Large Katla carp raised in clean river-fed ponds and delivered fresh on ice.",
    image:
      "https://thumb.wikimedia.org/wikipedia/commons/thumb/e/e0/Catla_catla.JPG/1280px-Catla_catla.JPG",
  },
  {
    name: "Bagda Prawn",
    category: "Fish",
    season: "Monsoon & winter",
    description:
      "Plump black tiger prawns from coastal Barishal farms, chilled and packed for quick delivery.",
    image: unsplash("1565680018434-b513d5e5fd47"),
  },
  {
    name: "Fresh Cow Milk",
    category: "Honey & Dairy",
    season: "Year-round harvest",
    description:
      "Pure, creamy milk from Sylhet dairy farms, chilled and delivered fresh without added water.",
    image: unsplash("1550583724-b2692b85b150"),
  },
  {
    name: "Deshi Ghee",
    category: "Honey & Dairy",
    season: "Year-round production",
    description:
      "Slow-churned deshi ghee with a rich caramel aroma, made from fresh cow milk in Rajshahi.",
    image: unsplash("1589985270826-4b7bb135bc9d"),
  },
  {
    name: "Farm Eggs",
    category: "Honey & Dairy",
    season: "Year-round production",
    description:
      "Clean, fresh farm eggs collected daily from free-range poultry farms in Bogura.",
    image: unsplash("1506976785307-8732e854ad03"),
  },
  {
    name: "Patali Date Jaggery",
    category: "Honey & Dairy",
    season: "Winter (December–February)",
    description:
      "Traditional patali date jaggery with a deep caramel flavour, hand-crafted in Sylhet villages.",
    image:
      "https://thumb.wikimedia.org/wikipedia/commons/thumb/0/09/Sa-indian-gud.jpg/1280px-Sa-indian-gud.jpg",
  },
  {
    name: "Dry Red Chilli",
    category: "Spice",
    season: "Winter & spring",
    description:
      "Sun-dried red chillies with bold colour and medium heat, cleaned and sorted by hand in Bogura.",
    image:
      "https://thumb.wikimedia.org/wikipedia/commons/thumb/5/50/Madame_Jeanette_and_other_chillies.jpg/1280px-Madame_Jeanette_and_other_chillies.jpg",
  },
  {
    name: "Cumin Seeds (Jeera)",
    category: "Spice",
    season: "Post-harvest, year-round",
    description:
      "Aromatic cumin seeds with a warm earthy fragrance, cleaned and packed fresh for spice blends.",
    image: unsplash("1615485500704-8e990f9900f7"),
  },
  {
    name: "Panch Phoron Spice Blend",
    category: "Spice",
    season: "Year-round blend",
    description:
      "Classic five-spice Bengali blend of cumin, mustard, fenugreek, nigella, and fennel, freshly mixed.",
    image: unsplash("1596040033229-a9821ebd058d"),
  },
  {
    name: "Chickpea (Chola)",
    category: "Rice & Grain",
    season: "Winter harvest",
    description:
      "Plump, creamy chickpeas sorted and cleaned in Bogura, perfect for curries and snacks.",
    image: unsplash("1515543904379-3d757afe72e4"),
  },
  {
    name: "Red Lentil (Masoor Dal)",
    category: "Rice & Grain",
    season: "Year-round harvest",
    description:
      "Bright orange-red masoor dal milled from local lentils and packed fresh for everyday meals.",
    image:
      "https://thumb.wikimedia.org/wikipedia/commons/thumb/d/da/3_types_of_lentil.jpg/1280px-3_types_of_lentil.jpg",
  },
  {
    name: "Mung Dal",
    category: "Rice & Grain",
    season: "Year-round harvest",
    description:
      "Tender green mung beans from Rajshahi farms, cleaned and ready for dal, sprouts, and khichuri.",
    image:
      "https://thumb.wikimedia.org/wikipedia/commons/thumb/8/86/Mung_beans_%28Vigna_radiata%29.jpg/1280px-Mung_beans_%28Vigna_radiata%29.jpg",
  },
  {
    name: "Mustard Oil",
    category: "Spice",
    season: "Year-round production",
    description:
      "Cold-pressed mustard oil with a sharp, authentic aroma, bottled fresh from Sylhet's local mills.",
    image: unsplash("1474979266404-7eaacbcd87c5"),
  },
];

type SeedOrderStatus = "confirmed" | "dispatched" | "delivered";

type SeedBatchOrder = {
  buyerKey: string;
  quantityKg: number;
  status: SeedOrderStatus;
};

type SeedBatch = {
  cropName: string;
  operatorKey: string;
  title: string;
  description: string;
  district: string;
  harvestInDays: number;
  totalKg: number;
  pricePerKg: number;
  minOrderKg: number;
  deliveryCharge: number;
  status: BatchStatus;
  soldOut?: boolean;
  createdDaysAgo: number;
  orders: SeedBatchOrder[];
};

const seedBatches: SeedBatch[] = [
  {
    cropName: "Himsagar Mango",
    operatorKey: "operator1",
    title: "Rajshahi Himsagar Mango — 1,200 kg",
    description:
      "This week's freshest shipment of Rajshahi Himsagar mangoes. Harvested at dawn, sorted by hand, and packed in ventilated crates for city delivery.",
    district: "Rajshahi",
    harvestInDays: 14,
    totalKg: 1200,
    pricePerKg: 120,
    minOrderKg: 10,
    deliveryCharge: 120,
    status: "open",
    createdDaysAgo: 0.4,
    orders: [
      { buyerKey: "buyer1", quantityKg: 40, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 60, status: "confirmed" },
    ],
  },
  {
    cropName: "Langra Mango",
    operatorKey: "operator1",
    title: "Chapainawabganj Langra Mango — 900 kg",
    description:
      "Aromatic, juicy Langra mangoes from mature trees in Chapainawabganj. Pre-order now and receive them freshly picked on harvest day.",
    district: "Chapainawabganj",
    harvestInDays: 21,
    totalKg: 900,
    pricePerKg: 110,
    minOrderKg: 10,
    deliveryCharge: 120,
    status: "open",
    createdDaysAgo: 1,
    orders: [
      { buyerKey: "buyer1", quantityKg: 30, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 60, status: "confirmed" },
    ],
  },
  {
    cropName: "Bombai Litchi",
    operatorKey: "operator1",
    title: "Rajshahi Bombai Litchi — 600 kg",
    description:
      "Sweet, plump Bombai litchis packed in bunches with leaves to lock in freshness. Limited seasonal harvest from Rajshahi orchards.",
    district: "Rajshahi",
    harvestInDays: 9,
    totalKg: 600,
    pricePerKg: 220,
    minOrderKg: 5,
    deliveryCharge: 130,
    status: "open",
    createdDaysAgo: 1.6,
    orders: [
      { buyerKey: "buyer1", quantityKg: 15, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 25, status: "confirmed" },
    ],
  },
  {
    cropName: "Wild Forest Honey",
    operatorKey: "operator2",
    title: "Sylhet Wild Forest Honey — 180 kg",
    description:
      "Raw wild honey harvested sustainably by Sylhet hill families. Unheated and unfiltered, with a deep floral aroma and natural crystallization.",
    district: "Sylhet",
    harvestInDays: 25,
    totalKg: 180,
    pricePerKg: 650,
    minOrderKg: 1,
    deliveryCharge: 100,
    status: "open",
    createdDaysAgo: 4,
    orders: [
      { buyerKey: "buyer1", quantityKg: 4, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 6, status: "confirmed" },
    ],
  },
  {
    cropName: "Padma Hilsa",
    operatorKey: "operator3",
    title: "Padma Hilsa Catch — 350 kg",
    description:
      "Fresh Padma hilsa from Barishal's river ghats, iced within minutes of landing and delivered in insulated boxes.",
    district: "Barishal",
    harvestInDays: 11,
    totalKg: 350,
    pricePerKg: 950,
    minOrderKg: 2,
    deliveryCharge: 150,
    status: "open",
    createdDaysAgo: 3,
    orders: [
      { buyerKey: "buyer1", quantityKg: 5, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 10, status: "confirmed" },
    ],
  },
  {
    cropName: "Fresh Brinjal",
    operatorKey: "operator3",
    title: "Barishal Fresh Brinjal — 800 kg",
    description:
      "Glossy, tender brinjals picked at the right size by Barishal cooperative farmers. Ideal for households and restaurants.",
    district: "Barishal",
    harvestInDays: 16,
    totalKg: 800,
    pricePerKg: 55,
    minOrderKg: 10,
    deliveryCharge: 100,
    status: "open",
    createdDaysAgo: 6,
    orders: [
      { buyerKey: "buyer1", quantityKg: 20, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 30, status: "confirmed" },
    ],
  },
  {
    cropName: "Bogura Potatoes",
    operatorKey: "operator4",
    title: "Bogura Potatoes — 2,500 kg",
    description:
      "Freshly lifted, firm Bogura potatoes graded by size and stored in ventilated crates. Perfect for families, canteens and small retailers.",
    district: "Bogura",
    harvestInDays: 30,
    totalKg: 2500,
    pricePerKg: 32,
    minOrderKg: 50,
    deliveryCharge: 180,
    status: "open",
    createdDaysAgo: 5,
    orders: [
      { buyerKey: "buyer1", quantityKg: 100, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 150, status: "confirmed" },
    ],
  },
  {
    cropName: "Sylhet Green Chilli",
    operatorKey: "operator2",
    title: "Sylhet Green Chilli — 300 kg",
    description:
      "Bright, medium-hot green chillies picked every morning from Sylhet valley farms and packed in breathable baskets.",
    district: "Sylhet",
    harvestInDays: 7,
    totalKg: 300,
    pricePerKg: 90,
    minOrderKg: 5,
    deliveryCharge: 110,
    status: "open",
    createdDaysAgo: 0.25,
    orders: [
      { buyerKey: "buyer1", quantityKg: 10, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 15, status: "confirmed" },
    ],
  },
  {
    cropName: "Kataribhog Aromatic Rice",
    operatorKey: "operator2",
    title: "Sylhet Kataribhog Rice — 1,000 kg",
    description:
      "This small-batch Kataribhog harvest sold out quickly. Join the next harvest waitlist by browsing other open batches.",
    district: "Sylhet",
    harvestInDays: 20,
    totalKg: 1000,
    pricePerKg: 95,
    minOrderKg: 25,
    deliveryCharge: 160,
    status: "open",
    soldOut: true,
    createdDaysAgo: 2.5,
    orders: [
      { buyerKey: "buyer1", quantityKg: 400, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 600, status: "confirmed" },
    ],
  },
  {
    cropName: "Himsagar Mango",
    operatorKey: "operator1",
    title: "Rajshahi Himsagar Mango — Early Dispatch (600 kg)",
    description:
      "An early-season Himsagar batch that has already been harvested and handed to the courier for city delivery.",
    district: "Rajshahi",
    harvestInDays: -1,
    totalKg: 600,
    pricePerKg: 120,
    minOrderKg: 10,
    deliveryCharge: 120,
    status: "dispatched",
    createdDaysAgo: 20,
    orders: [
      { buyerKey: "buyer1", quantityKg: 100, status: "dispatched" },
      { buyerKey: "buyer2", quantityKg: 150, status: "dispatched" },
    ],
  },
  {
    cropName: "Bogura Potatoes",
    operatorKey: "operator4",
    title: "Bogura Potatoes — Winter Delivery (800 kg)",
    description:
      "A completed winter potato harvest that was delivered to buyers across Dhaka and Chattogram.",
    district: "Bogura",
    harvestInDays: -12,
    totalKg: 800,
    pricePerKg: 30,
    minOrderKg: 50,
    deliveryCharge: 180,
    status: "delivered",
    createdDaysAgo: 35,
    orders: [
      { buyerKey: "buyer1", quantityKg: 300, status: "delivered" },
      { buyerKey: "buyer2", quantityKg: 500, status: "delivered" },
    ],
  },
  {
    cropName: "Bombai Litchi",
    operatorKey: "operator2",
    title: "Sylhet Bombai Litchi — Cancelled Harvest (450 kg)",
    description:
      "This harvest was cancelled after unseasonal rain affected the orchard. No orders were processed for this batch.",
    district: "Sylhet",
    harvestInDays: 6,
    totalKg: 450,
    pricePerKg: 200,
    minOrderKg: 5,
    deliveryCharge: 130,
    status: "cancelled",
    createdDaysAgo: 7,
    orders: [],
  },
  {
    cropName: "Padma Hilsa",
    operatorKey: "operator3",
    title: "Padma Hilsa — Morning River Catch (280 kg)",
    description:
      "A second hilsa harvest from Barishal's river ghats, iced at dawn and packed in insulated boxes for same-week delivery.",
    district: "Barishal",
    harvestInDays: 8,
    totalKg: 280,
    pricePerKg: 980,
    minOrderKg: 2,
    deliveryCharge: 150,
    status: "open",
    createdDaysAgo: 1.2,
    orders: [
      { buyerKey: "buyer1", quantityKg: 8, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 6, status: "confirmed" },
    ],
  },
  {
    cropName: "Sylhet Green Chilli",
    operatorKey: "operator2",
    title: "Sylhet Green Chilli — Farm Fresh (250 kg)",
    description:
      "Hand-picked green chillies from Sylhet valley farms, packed in breathable baskets to stay crisp and bright.",
    district: "Sylhet",
    harvestInDays: 5,
    totalKg: 250,
    pricePerKg: 85,
    minOrderKg: 5,
    deliveryCharge: 100,
    status: "open",
    createdDaysAgo: 0.5,
    orders: [
      { buyerKey: "buyer1", quantityKg: 10, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 20, status: "confirmed" },
    ],
  },
  {
    cropName: "Wheat",
    operatorKey: "operator1",
    title: "Rajshahi Wheat — Golden Harvest (1,800 kg)",
    description:
      "Freshly harvested golden wheat from Rajshahi, cleaned, sun-dried, and bagged for home cooks and bakeries.",
    district: "Rajshahi",
    harvestInDays: 18,
    totalKg: 1800,
    pricePerKg: 42,
    minOrderKg: 25,
    deliveryCharge: 170,
    status: "open",
    createdDaysAgo: 1.5,
    orders: [
      { buyerKey: "buyer1", quantityKg: 100, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 150, status: "confirmed" },
    ],
  },
  {
    cropName: "Wheat",
    operatorKey: "operator4",
    title: "Bogura Wheat — Farmers Batch (1,500 kg)",
    description:
      "Hard red winter wheat grown by Bogura farmer families, ideal for homemade atta and bakery flour.",
    district: "Bogura",
    harvestInDays: 24,
    totalKg: 1500,
    pricePerKg: 40,
    minOrderKg: 25,
    deliveryCharge: 160,
    status: "open",
    createdDaysAgo: 3.2,
    orders: [
      { buyerKey: "buyer1", quantityKg: 75, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 125, status: "confirmed" },
    ],
  },
  {
    cropName: "Corn (Maize)",
    operatorKey: "operator4",
    title: "Bogura Corn (Maize) — Sweet Harvest (1,200 kg)",
    description:
      "Sweet, milky corn cobs harvested at peak tenderness from Bogura farms. Great for roasting, boiling, and soups.",
    district: "Bogura",
    harvestInDays: 12,
    totalKg: 1200,
    pricePerKg: 38,
    minOrderKg: 20,
    deliveryCharge: 140,
    status: "open",
    createdDaysAgo: 0.8,
    orders: [
      { buyerKey: "buyer1", quantityKg: 60, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 90, status: "confirmed" },
    ],
  },
  {
    cropName: "Corn (Maize)",
    operatorKey: "operator1",
    title: "Rajshahi Corn (Maize) — Bulk Batch (1,000 kg)",
    description:
      "Freshly harvested Rajshahi maize for families, snack makers, and poultry farms, packed in breathable sacks.",
    district: "Rajshahi",
    harvestInDays: 16,
    totalKg: 1000,
    pricePerKg: 36,
    minOrderKg: 20,
    deliveryCharge: 140,
    status: "open",
    createdDaysAgo: 2.2,
    orders: [
      { buyerKey: "buyer1", quantityKg: 40, status: "confirmed" },
    ],
  },
  {
    cropName: "Deshi Tomato",
    operatorKey: "operator1",
    title: "Rajshahi Deshi Tomato — 700 kg",
    description:
      "Vine-ripened deshi tomatoes with deep red colour and juicy flesh, picked early morning and packed in crates.",
    district: "Rajshahi",
    harvestInDays: 6,
    totalKg: 700,
    pricePerKg: 48,
    minOrderKg: 10,
    deliveryCharge: 100,
    status: "open",
    createdDaysAgo: 0.6,
    orders: [
      { buyerKey: "buyer1", quantityKg: 25, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 35, status: "confirmed" },
    ],
  },
  {
    cropName: "Red Onion",
    operatorKey: "operator1",
    title: "Rajshahi Red Onion — 1,100 kg",
    description:
      "Well-cured red onions with firm layers and a sweet-sharp finish, sorted by size for easy storage.",
    district: "Rajshahi",
    harvestInDays: 22,
    totalKg: 1100,
    pricePerKg: 55,
    minOrderKg: 20,
    deliveryCharge: 140,
    status: "open",
    createdDaysAgo: 4,
    orders: [
      { buyerKey: "buyer1", quantityKg: 40, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 60, status: "confirmed" },
    ],
  },
  {
    cropName: "Country Garlic",
    operatorKey: "operator4",
    title: "Bogura Country Garlic — 450 kg",
    description:
      "Aromatic deshi garlic bulbs with tight papery skins, freshly dug and cleaned in Bogura.",
    district: "Bogura",
    harvestInDays: 19,
    totalKg: 450,
    pricePerKg: 140,
    minOrderKg: 5,
    deliveryCharge: 120,
    status: "open",
    createdDaysAgo: 2.8,
    orders: [
      { buyerKey: "buyer1", quantityKg: 10, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 15, status: "confirmed" },
    ],
  },
  {
    cropName: "Snow Cauliflower",
    operatorKey: "operator4",
    title: "Bogura Snow Cauliflower — 650 kg",
    description:
      "Compact white cauliflower heads with crisp outer leaves, harvested early morning for city kitchens.",
    district: "Bogura",
    harvestInDays: 10,
    totalKg: 650,
    pricePerKg: 36,
    minOrderKg: 10,
    deliveryCharge: 100,
    status: "open",
    createdDaysAgo: 0.9,
    orders: [
      { buyerKey: "buyer1", quantityKg: 20, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 30, status: "confirmed" },
    ],
  },
  {
    cropName: "Winter Cabbage",
    operatorKey: "operator4",
    title: "Bogura Winter Cabbage — 900 kg",
    description:
      "Tight, sweet cabbage heads grown in Bogura's cool season fields and packed in ventilated crates.",
    district: "Bogura",
    harvestInDays: 13,
    totalKg: 900,
    pricePerKg: 28,
    minOrderKg: 15,
    deliveryCharge: 100,
    status: "open",
    createdDaysAgo: 1.4,
    orders: [
      { buyerKey: "buyer1", quantityKg: 30, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 45, status: "confirmed" },
    ],
  },
  {
    cropName: "Sweet Carrot",
    operatorKey: "operator4",
    title: "Bogura Sweet Carrot — 500 kg",
    description:
      "Crunchy orange carrots pulled fresh from sandy soil, sweet enough for salads and juices.",
    district: "Bogura",
    harvestInDays: 9,
    totalKg: 500,
    pricePerKg: 42,
    minOrderKg: 10,
    deliveryCharge: 100,
    status: "open",
    createdDaysAgo: 1,
    orders: [
      { buyerKey: "buyer1", quantityKg: 20, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 25, status: "confirmed" },
    ],
  },
  {
    cropName: "Palong Shak (Spinach)",
    operatorKey: "operator2",
    title: "Sylhet Palong Shak (Spinach) — 300 kg",
    description:
      "Tender green spinach bunches cut fresh at dawn from Sylhet valley plots and bundled with care.",
    district: "Sylhet",
    harvestInDays: 4,
    totalKg: 300,
    pricePerKg: 30,
    minOrderKg: 5,
    deliveryCharge: 80,
    status: "open",
    createdDaysAgo: 0.3,
    orders: [
      { buyerKey: "buyer1", quantityKg: 15, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 10, status: "confirmed" },
    ],
  },
  {
    cropName: "Green Papaya",
    operatorKey: "operator3",
    title: "Barishal Green Papaya — 750 kg",
    description:
      "Firm, mild green papayas from Barishal homestead farms, ideal for curries, salads, and traditional dishes.",
    district: "Barishal",
    harvestInDays: 8,
    totalKg: 750,
    pricePerKg: 28,
    minOrderKg: 10,
    deliveryCharge: 90,
    status: "open",
    createdDaysAgo: 1.8,
    orders: [
      { buyerKey: "buyer1", quantityKg: 25, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 20, status: "confirmed" },
    ],
  },
  {
    cropName: "Thai Guava",
    operatorKey: "operator3",
    title: "Barishal Thai Guava — 600 kg",
    description:
      "Crunchy Thai guavas with pale green skin and sweet pink flesh, harvested from mature Barishal orchards.",
    district: "Barishal",
    harvestInDays: 11,
    totalKg: 600,
    pricePerKg: 65,
    minOrderKg: 5,
    deliveryCharge: 100,
    status: "open",
    createdDaysAgo: 2.4,
    orders: [
      { buyerKey: "buyer1", quantityKg: 15, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 20, status: "confirmed" },
    ],
  },
  {
    cropName: "Sagor Banana",
    operatorKey: "operator3",
    title: "Barishal Sagor Banana — 800 kg",
    description:
      "Naturally ripened Sagor bananas in hand-cut bunches, sweet and creamy from Barishal gardens.",
    district: "Barishal",
    harvestInDays: 7,
    totalKg: 800,
    pricePerKg: 25,
    minOrderKg: 10,
    deliveryCharge: 90,
    status: "open",
    createdDaysAgo: 1.1,
    orders: [
      { buyerKey: "buyer1", quantityKg: 30, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 40, status: "confirmed" },
    ],
  },
  {
    cropName: "Honey Queen Pineapple",
    operatorKey: "operator2",
    title: "Sylhet Honey Queen Pineapple — 500 kg",
    description:
      "Fragrant golden pineapples from Sylhet hill slopes, cut at peak sweetness and packed in straw-lined crates.",
    district: "Sylhet",
    harvestInDays: 15,
    totalKg: 500,
    pricePerKg: 55,
    minOrderKg: 5,
    deliveryCharge: 120,
    status: "open",
    createdDaysAgo: 2,
    orders: [
      { buyerKey: "buyer1", quantityKg: 20, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 25, status: "confirmed" },
    ],
  },
  {
    cropName: "Riverbank Watermelon",
    operatorKey: "operator3",
    title: "Barishal Riverbank Watermelon — 1,300 kg",
    description:
      "Sweet, crisp watermelons grown on Barishal's riverbanks, harvested at full ripeness for summer refreshment.",
    district: "Barishal",
    harvestInDays: 9,
    totalKg: 1300,
    pricePerKg: 22,
    minOrderKg: 20,
    deliveryCharge: 150,
    status: "open",
    createdDaysAgo: 1.5,
    orders: [
      { buyerKey: "buyer1", quantityKg: 100, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 150, status: "confirmed" },
    ],
  },
  {
    cropName: "Elachi Lemon",
    operatorKey: "operator2",
    title: "Sylhet Elachi Lemon — 350 kg",
    description:
      "Small, intensely fragrant Elachi lemons with thin skins, picked fresh from Sylhet homestead gardens.",
    district: "Sylhet",
    harvestInDays: 6,
    totalKg: 350,
    pricePerKg: 70,
    minOrderKg: 5,
    deliveryCharge: 90,
    status: "open",
    createdDaysAgo: 0.7,
    orders: [
      { buyerKey: "buyer1", quantityKg: 10, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 15, status: "confirmed" },
    ],
  },
  {
    cropName: "Deshi Jackfruit",
    operatorKey: "operator2",
    title: "Sylhet Deshi Jackfruit — 700 kg",
    description:
      "Aromatic deshi jackfruit with sweet golden bulbs, harvested from mature Sylhet homestead trees.",
    district: "Sylhet",
    harvestInDays: 17,
    totalKg: 700,
    pricePerKg: 50,
    minOrderKg: 10,
    deliveryCharge: 130,
    status: "open",
    createdDaysAgo: 3,
    orders: [
      { buyerKey: "buyer1", quantityKg: 25, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 35, status: "confirmed" },
    ],
  },
  {
    cropName: "Amrapali Mango",
    operatorKey: "operator1",
    title: "Rajshahi Amrapali Mango — 500 kg",
    description:
      "Deep-orange Amrapali mangoes with rich, fibreless pulp, hand-picked at peak ripeness from Rajshahi orchards.",
    district: "Rajshahi",
    harvestInDays: 12,
    totalKg: 500,
    pricePerKg: 135,
    minOrderKg: 10,
    deliveryCharge: 120,
    status: "open",
    createdDaysAgo: 1.2,
    orders: [
      { buyerKey: "buyer1", quantityKg: 20, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 30, status: "confirmed" },
    ],
  },
  {
    cropName: "Padma Rui",
    operatorKey: "operator3",
    title: "Padma Rui — Fresh Catch (220 kg)",
    description:
      "Fresh Padma rui with firm white flesh, caught from river ghats and iced immediately for delivery.",
    district: "Barishal",
    harvestInDays: 5,
    totalKg: 220,
    pricePerKg: 380,
    minOrderKg: 2,
    deliveryCharge: 130,
    status: "open",
    createdDaysAgo: 0.4,
    orders: [
      { buyerKey: "buyer1", quantityKg: 6, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 8, status: "confirmed" },
    ],
  },
  {
    cropName: "Padma Katla",
    operatorKey: "operator3",
    title: "Padma Katla — Fresh Catch (240 kg)",
    description:
      "Large Katla carp raised in clean river-fed ponds and delivered fresh on ice from Barishal.",
    district: "Barishal",
    harvestInDays: 6,
    totalKg: 240,
    pricePerKg: 350,
    minOrderKg: 2,
    deliveryCharge: 130,
    status: "open",
    createdDaysAgo: 0.9,
    orders: [
      { buyerKey: "buyer1", quantityKg: 8, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 10, status: "confirmed" },
    ],
  },
  {
    cropName: "Bagda Prawn",
    operatorKey: "operator3",
    title: "Barishal Bagda Prawn — 180 kg",
    description:
      "Plump black tiger prawns from coastal Barishal farms, chilled and packed for quick delivery.",
    district: "Barishal",
    harvestInDays: 9,
    totalKg: 180,
    pricePerKg: 720,
    minOrderKg: 1,
    deliveryCharge: 140,
    status: "open",
    createdDaysAgo: 1.3,
    orders: [
      { buyerKey: "buyer1", quantityKg: 3, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 4, status: "confirmed" },
    ],
  },
  {
    cropName: "Fresh Cow Milk",
    operatorKey: "operator2",
    title: "Sylhet Fresh Cow Milk — 400 kg",
    description:
      "Pure, creamy milk from Sylhet dairy farms, chilled and delivered fresh without added water.",
    district: "Sylhet",
    harvestInDays: 2,
    totalKg: 400,
    pricePerKg: 85,
    minOrderKg: 5,
    deliveryCharge: 100,
    status: "open",
    createdDaysAgo: 0.2,
    orders: [
      { buyerKey: "buyer1", quantityKg: 10, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 15, status: "confirmed" },
    ],
  },
  {
    cropName: "Deshi Ghee",
    operatorKey: "operator1",
    title: "Rajshahi Deshi Ghee — 120 kg",
    description:
      "Slow-churned deshi ghee with a rich caramel aroma, made from fresh cow milk in Rajshahi.",
    district: "Rajshahi",
    harvestInDays: 10,
    totalKg: 120,
    pricePerKg: 1400,
    minOrderKg: 1,
    deliveryCharge: 120,
    status: "open",
    createdDaysAgo: 2.1,
    orders: [
      { buyerKey: "buyer1", quantityKg: 2, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 3, status: "confirmed" },
    ],
  },
  {
    cropName: "Farm Eggs",
    operatorKey: "operator4",
    title: "Bogura Farm Eggs — 500 kg",
    description:
      "Clean, fresh farm eggs collected daily from free-range poultry farms in Bogura.",
    district: "Bogura",
    harvestInDays: 3,
    totalKg: 500,
    pricePerKg: 135,
    minOrderKg: 2,
    deliveryCharge: 100,
    status: "open",
    createdDaysAgo: 0.5,
    orders: [
      { buyerKey: "buyer1", quantityKg: 5, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 8, status: "confirmed" },
    ],
  },
  {
    cropName: "Patali Date Jaggery",
    operatorKey: "operator2",
    title: "Sylhet Patali Date Jaggery — 160 kg",
    description:
      "Traditional patali date jaggery with a deep caramel flavour, hand-crafted in Sylhet villages.",
    district: "Sylhet",
    harvestInDays: 14,
    totalKg: 160,
    pricePerKg: 280,
    minOrderKg: 2,
    deliveryCharge: 100,
    status: "open",
    createdDaysAgo: 1.6,
    orders: [
      { buyerKey: "buyer1", quantityKg: 4, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 6, status: "confirmed" },
    ],
  },
  {
    cropName: "Dry Red Chilli",
    operatorKey: "operator4",
    title: "Bogura Dry Red Chilli — 280 kg",
    description:
      "Sun-dried red chillies with bold colour and medium heat, cleaned and sorted by hand in Bogura.",
    district: "Bogura",
    harvestInDays: 18,
    totalKg: 280,
    pricePerKg: 220,
    minOrderKg: 5,
    deliveryCharge: 110,
    status: "open",
    createdDaysAgo: 2.7,
    orders: [
      { buyerKey: "buyer1", quantityKg: 10, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 12, status: "confirmed" },
    ],
  },
  {
    cropName: "Cumin Seeds (Jeera)",
    operatorKey: "operator1",
    title: "Rajshahi Cumin Seeds (Jeera) — 140 kg",
    description:
      "Aromatic cumin seeds with a warm earthy fragrance, cleaned and packed fresh for spice blends.",
    district: "Rajshahi",
    harvestInDays: 26,
    totalKg: 140,
    pricePerKg: 520,
    minOrderKg: 1,
    deliveryCharge: 90,
    status: "open",
    createdDaysAgo: 3.6,
    orders: [
      { buyerKey: "buyer1", quantityKg: 3, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 4, status: "confirmed" },
    ],
  },
  {
    cropName: "Panch Phoron Spice Blend",
    operatorKey: "operator2",
    title: "Sylhet Panch Phoron Blend — 100 kg",
    description:
      "Classic five-spice Bengali blend of cumin, mustard, fenugreek, nigella, and fennel, freshly mixed.",
    district: "Sylhet",
    harvestInDays: 12,
    totalKg: 100,
    pricePerKg: 380,
    minOrderKg: 1,
    deliveryCharge: 90,
    status: "open",
    createdDaysAgo: 2.9,
    orders: [
      { buyerKey: "buyer1", quantityKg: 2, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 3, status: "confirmed" },
    ],
  },
  {
    cropName: "Chickpea (Chola)",
    operatorKey: "operator4",
    title: "Bogura Chickpea (Chola) — 750 kg",
    description:
      "Plump, creamy chickpeas sorted and cleaned in Bogura, perfect for curries and snacks.",
    district: "Bogura",
    harvestInDays: 20,
    totalKg: 750,
    pricePerKg: 95,
    minOrderKg: 10,
    deliveryCharge: 140,
    status: "open",
    createdDaysAgo: 3.4,
    orders: [
      { buyerKey: "buyer1", quantityKg: 30, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 40, status: "confirmed" },
    ],
  },
  {
    cropName: "Red Lentil (Masoor Dal)",
    operatorKey: "operator1",
    title: "Rajshahi Masoor Dal — 900 kg",
    description:
      "Bright orange-red masoor dal milled from local lentils and packed fresh for everyday meals.",
    district: "Rajshahi",
    harvestInDays: 15,
    totalKg: 900,
    pricePerKg: 125,
    minOrderKg: 10,
    deliveryCharge: 150,
    status: "open",
    createdDaysAgo: 2.5,
    orders: [
      { buyerKey: "buyer1", quantityKg: 40, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 50, status: "confirmed" },
    ],
  },
  {
    cropName: "Mung Dal",
    operatorKey: "operator1",
    title: "Rajshahi Mung Dal — 650 kg",
    description:
      "Tender green mung beans from Rajshahi farms, cleaned and ready for dal, sprouts, and khichuri.",
    district: "Rajshahi",
    harvestInDays: 17,
    totalKg: 650,
    pricePerKg: 145,
    minOrderKg: 10,
    deliveryCharge: 150,
    status: "open",
    createdDaysAgo: 3.1,
    orders: [
      { buyerKey: "buyer1", quantityKg: 25, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 35, status: "confirmed" },
    ],
  },
  {
    cropName: "Mustard Oil",
    operatorKey: "operator2",
    title: "Sylhet Cold-Pressed Mustard Oil — 300 kg",
    description:
      "Cold-pressed mustard oil with a sharp, authentic aroma, bottled fresh from Sylhet's local mills.",
    district: "Sylhet",
    harvestInDays: 10,
    totalKg: 300,
    pricePerKg: 320,
    minOrderKg: 5,
    deliveryCharge: 110,
    status: "open",
    createdDaysAgo: 1.7,
    orders: [
      { buyerKey: "buyer1", quantityKg: 10, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 12, status: "confirmed" },
    ],
  },
];

// ---------------------------------------------------------------------------
// Seeding
// ---------------------------------------------------------------------------
type SeededUser = {
  _id: Types.ObjectId;
  name: string;
  email: string;
  phone: string;
  district: string;
  address: string;
  farmName: string;
};

type SeededCrop = {
  _id: Types.ObjectId;
  name: string;
  category: CropCategory;
  image: string;
};

async function seedUsersAndAccounts(): Promise<
  Map<string, SeededUser>
> {
  const database = mongoose.connection.db;

  if (!database) {
    throw new Error("MongoDB connection is not ready.");
  }

  const accounts = database.collection("account");
  const usersByKey = new Map<string, SeededUser>();
  const timestamp = now();

  for (const seedUser of seedUsers) {
    const user = await UserModel.findOneAndUpdate(
      { email: seedUser.email },
      {
        $set: {
          name: seedUser.name,
          email: seedUser.email,
          emailVerified: true,
          image: seedUser.image,
          role: seedUser.role,
          isVerified: seedUser.isVerified,
          phone: seedUser.phone,
          district: seedUser.district,
          address: seedUser.address,
          farmName: seedUser.farmName,
          updatedAt: timestamp,
        },
        $setOnInsert: {
          createdAt: timestamp,
        },
      },
      { upsert: true, returnDocument: "after" }
    ).lean<SeededUser | null>();

    if (!user) {
      throw new Error(`Unable to seed user ${seedUser.email}.`);
    }

    const userIdHex = user._id.toHexString();
    const passwordHash = await hashPassword(seedUser.password);

    await accounts.updateOne(
      { userId: user._id, providerId: "credential" },
      {
        $set: {
          accountId: userIdHex,
          userId: user._id,
          providerId: "credential",
          password: passwordHash,
          updatedAt: timestamp,
        },
        $setOnInsert: {
          createdAt: timestamp,
        },
      },
      { upsert: true }
    );

    usersByKey.set(seedUser.key, user);
  }

  return usersByKey;
}

async function removeLegacyCropIndexes(): Promise<void> {
  const database = mongoose.connection.db;

  if (!database) {
    throw new Error("MongoDB connection is not ready.");
  }

  const cropsCollection = database.collection("crops");
  const indexes = await cropsCollection.indexes();
  const legacyIndexes = indexes.filter((index) => {
    const keys = Object.keys(index.key ?? {});
    return (
      index.name === "slug_1" ||
      index.name === "originDistricts_1" ||
      index.name === "seasons_1" ||
      keys.some((key) =>
        ["slug", "originDistricts", "seasons"].includes(key)
      )
    );
  });

  for (const index of legacyIndexes) {
    if (index.name) {
      await cropsCollection.dropIndex(index.name);
      console.log(`Removed obsolete crop index: ${index.name}`);
    }
  }
}

async function upsertCrops(): Promise<Map<string, SeededCrop>> {
  await removeLegacyCropIndexes();

  const cropsByName = new Map<string, SeededCrop>();
  const timestamp = now();

  for (const seedCrop of seedCrops) {
    const crop = await CropModel.findOneAndUpdate(
      { name: seedCrop.name },
      {
        $set: {
          name: seedCrop.name,
          category: seedCrop.category,
          season: seedCrop.season,
          description: seedCrop.description,
          image: seedCrop.image,
          isActive: true,
        },
        $setOnInsert: {
          createdAt: timestamp,
        },
      },
      { upsert: true, returnDocument: "after" }
    ).lean<SeededCrop | null>();

    if (!crop) {
      throw new Error(`Unable to seed crop ${seedCrop.name}.`);
    }

    cropsByName.set(seedCrop.name, crop);
  }

  return cropsByName;
}

async function seedBatchesAndOrders(
  usersByKey: Map<string, SeededUser>,
  cropsByName: Map<string, SeededCrop>
): Promise<void> {
  let orderSequence = 1;

  for (const seedBatch of seedBatches) {
    const crop = cropsByName.get(seedBatch.cropName);
    const operator = usersByKey.get(seedBatch.operatorKey);

    if (!crop) {
      throw new Error(`Missing seeded crop: ${seedBatch.cropName}`);
    }

    if (!operator) {
      throw new Error(`Missing seeded operator: ${seedBatch.operatorKey}`);
    }

    const soldKg = seedBatch.orders.reduce(
      (total, order) => total + order.quantityKg,
      0
    );
    const availableKg =
      seedBatch.status === "cancelled" || seedBatch.soldOut
        ? 0
        : Math.max(seedBatch.totalKg - soldKg, 0);

    if (soldKg > seedBatch.totalKg) {
      throw new Error(`Orders exceed total kg for batch: ${seedBatch.title}`);
    }

    const createdDate = daysAgo(seedBatch.createdDaysAgo);
    const harvestDate = daysFromNow(seedBatch.harvestInDays);

    const batch = await BatchModel.findOneAndUpdate(
      { title: seedBatch.title, operatorEmail: operator.email },
      {
        $set: {
          cropId: crop._id,
          cropName: crop.name,
          category: crop.category,
          title: seedBatch.title,
          description: seedBatch.description,
          image: crop.image,
          district: seedBatch.district,
          harvestDate,
          totalKg: seedBatch.totalKg,
          availableKg,
          pricePerKg: seedBatch.pricePerKg,
          minOrderKg: seedBatch.minOrderKg,
          deliveryCharge: seedBatch.deliveryCharge,
          status: seedBatch.status,
          operatorName: operator.name,
          operatorEmail: operator.email,
          farmName: operator.farmName,
          createdAt: createdDate,
        },
      },
      { upsert: true, returnDocument: "after" }
    ).lean<{
      _id: Types.ObjectId;
      cropName: string;
      image: string;
      harvestDate: Date;
      operatorEmail: string;
      farmName: string;
      title: string;
    } | null>();

    if (!batch) {
      throw new Error(`Unable to seed batch: ${seedBatch.title}`);
    }

    for (const [orderIndex, seedOrder] of seedBatch.orders.entries()) {
      const buyer = usersByKey.get(seedOrder.buyerKey);

      if (!buyer) {
        throw new Error(`Missing seeded buyer: ${seedOrder.buyerKey}`);
      }

      const sequence = orderSequence.toString().padStart(3, "0");
      orderSequence += 1;
      const tranId = `SEEDPAY${sequence}`;
      const valId = `SEEDVAL${sequence}`;
      const orderCreatedAt = addHours(createdDate, 2 + orderIndex);
      const paymentCreatedAt = addHours(orderCreatedAt, 0.1);
      const totalAmount =
        seedOrder.quantityKg * seedBatch.pricePerKg +
        seedBatch.deliveryCharge;

      const order = await OrderModel.findOneAndUpdate(
        { tranId },
        {
          $setOnInsert: {
            batchId: batch._id,
            batchTitle: batch.title,
            cropName: batch.cropName,
            image: batch.image,
            harvestDate: batch.harvestDate,
            operatorEmail: batch.operatorEmail,
            farmName: batch.farmName,
            buyerName: buyer.name,
            buyerEmail: buyer.email,
            buyerPhone: buyer.phone,
            deliveryAddress: buyer.address,
            deliveryDistrict: buyer.district,
            quantityKg: seedOrder.quantityKg,
            pricePerKg: seedBatch.pricePerKg,
            deliveryCharge: seedBatch.deliveryCharge,
            totalAmount,
            status: seedOrder.status,
            paymentStatus: "paid",
            tranId,
            createdAt: orderCreatedAt,
          },
        },
        { upsert: true, returnDocument: "after" }
      ).lean<{ _id: Types.ObjectId } | null>();

      if (!order) {
        throw new Error(`Unable to seed order ${tranId}.`);
      }

      await PaymentModel.updateOne(
        { tranId },
        {
          $setOnInsert: {
            orderId: order._id,
            batchId: batch._id,
            tranId,
            valId,
            amount: totalAmount,
            currency: "BDT",
            status: "VALID",
            cardType: orderIndex % 2 === 0 ? "VISA-SSL" : "MASTER-SSL",
            buyerEmail: buyer.email,
            operatorEmail: batch.operatorEmail,
            cropName: batch.cropName,
            createdAt: paymentCreatedAt,
          },
        },
        { upsert: true }
      );
    }
  }
}

async function main(): Promise<void> {
  await connectDatabase();

  try {
    const usersByKey = await seedUsersAndAccounts();
    const cropsByName = await upsertCrops();
    await seedBatchesAndOrders(usersByKey, cropsByName);

    const [userCount, cropCount, batchCount, orderCount, paymentCount] =
      await Promise.all([
        UserModel.countDocuments(),
        CropModel.countDocuments(),
        BatchModel.countDocuments(),
        OrderModel.countDocuments(),
        PaymentModel.countDocuments(),
      ]);

    console.log("KrishiHaat seed completed successfully.");
    console.log(
      `Totals in database: ${userCount} users, ${cropCount} crops, ${batchCount} batches, ${orderCount} orders, ${paymentCount} payments.`
    );
    console.log("Demo accounts:");
    for (const seedUser of seedUsers) {
      const label =
        seedUser.role === "admin"
          ? "Admin"
          : seedUser.role === "operator"
            ? seedUser.isVerified
              ? "Operator (verified)"
              : "Operator (pending verification)"
            : "Buyer";
      console.log(`  - ${label}: ${seedUser.email}`);
    }
    console.log(
      "Passwords are documented in README.md (override with SEED_* env vars)."
    );
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error: unknown) => {
  console.error("KrishiHaat seed failed.");
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
