import sqlite3
import random
from datetime import datetime, timedelta

DB_FILE = "store.db"

random.seed(42)  # same data every time you run it
today = datetime.now().replace(microsecond=0)
DATE_FORMAT = "%Y-%m-%d %H:%M:%S"

CUSTOMERS = [
    ("Aarav Sharma", "Bangalore"), ("Ananya Reddy", "Hyderabad"), ("Rohan Verma", "Delhi"),
    ("Isha Patel", "Ahmedabad"), ("Karthik Iyer", "Chennai"), ("Meera Nair", "Kochi"),
    ("Arjun Singh", "Delhi"), ("Diya Menon", "Bangalore"), ("Vivek Gupta", "Mumbai"),
    ("Sneha Kulkarni", "Pune"), ("Aditya Rao", "Bangalore"), ("Pooja Joshi", "Mumbai"),
    ("Rahul Das", "Kolkata"), ("Kavya Shetty", "Mangalore"), ("Nikhil Jain", "Jaipur"),
    ("Priya Pillai", "Chennai"), ("Siddharth Bose", "Kolkata"), ("Neha Agarwal", "Lucknow"),
    ("Varun Malhotra", "Delhi"), ("Riya Desai", "Surat"), ("Manish Yadav", "Patna"),
    ("Tanvi Hegde", "Bangalore"), ("Harsh Mehta", "Mumbai"), ("Shreya Ghosh", "Kolkata"),
    ("Akash Pandey", "Bhopal"), ("Nandini Rao", "Hyderabad"), ("Yash Thakur", "Indore"),
    ("Aishwarya Kumar", "Chennai"), ("Kunal Saxena", "Noida"), ("Lakshmi Naidu", "Vijayawada"),
]

PRODUCTS = [
    ("Wireless Earbuds", "Electronics", 2499),
    ("Bluetooth Speaker", "Electronics", 3299),
    ("Smart Watch", "Electronics", 5999),
    ("Power Bank 20000mAh", "Electronics", 1799),
    ("Mechanical Keyboard", "Electronics", 4499),
    ("Python Crash Course (Book)", "Books", 899),
    ("Atomic Habits (Book)", "Books", 499),
    ("Clean Code (Book)", "Books", 1199),
    ("Steel Water Bottle", "Home", 599),
    ("Desk Lamp", "Home", 1299),
    ("Coffee Mug Set", "Home", 799),
    ("Yoga Mat", "Fitness", 999),
    ("Dumbbell Set 10kg", "Fitness", 2199),
    ("Resistance Bands", "Fitness", 699),
    ("Running Shoes", "Fitness", 3999),
]

conn = sqlite3.connect(DB_FILE)
cursor = conn.cursor()

# Running this again resets all the data
cursor.executescript("""
DROP TABLE IF EXISTS order_items;
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS products;
DROP TABLE IF EXISTS customers;

CREATE TABLE customers (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    city TEXT NOT NULL,
    joined_at TEXT NOT NULL
);

CREATE TABLE products (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    price INTEGER NOT NULL
);

CREATE TABLE orders (
    id INTEGER PRIMARY KEY,
    customer_id INTEGER NOT NULL REFERENCES customers(id),
    created_at TEXT NOT NULL,
    status TEXT NOT NULL  -- delivered, shipped, cancelled, returned
);

CREATE TABLE order_items (
    id INTEGER PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id),
    product_id INTEGER NOT NULL REFERENCES products(id),
    quantity INTEGER NOT NULL,
    unit_price INTEGER NOT NULL
);
""")

# Customers
for name, city in CUSTOMERS:
    email = name.lower().replace(" ", ".") + "@example.com"
    joined_at = today - timedelta(days=random.randint(340, 400))
    cursor.execute(
        "INSERT INTO customers (name, email, city, joined_at) VALUES (?, ?, ?, ?)",
        (name, email, city, joined_at.strftime(DATE_FORMAT)),
    )

# Products
cursor.executemany("INSERT INTO products (name, category, price) VALUES (?, ?, ?)", PRODUCTS)

# Orders
orders = []
for customer_id in range(1, len(CUSTOMERS) + 1):
    if customer_id <= 6:
        # Repeat buyers who stopped ordering (nothing in the last 45 days)
        order_count, min_days_ago = random.randint(4, 7), 45
    elif customer_id <= 20:
        order_count, min_days_ago = random.randint(1, 6), 0
    else:
        order_count, min_days_ago = random.randint(0, 2), 0

    for _ in range(order_count):
        days_ago = random.randint(min_days_ago, 330)
        created_at = today - timedelta(days=days_ago, hours=random.randint(0, 23), minutes=random.randint(0, 59))
        status = random.choices(["delivered", "shipped", "cancelled", "returned"], weights=[75, 10, 10, 5])[0]
        if status == "shipped" and days_ago > 7:
            status = "delivered"
        if status == "delivered" and days_ago < 3:
            status = "shipped"
        orders.append((customer_id, created_at, status))

# Insert oldest first, so order ids follow the dates
orders.sort(key=lambda order: order[1])
for customer_id, created_at, status in orders:
    cursor.execute(
        "INSERT INTO orders (customer_id, created_at, status) VALUES (?, ?, ?)",
        (customer_id, created_at.strftime(DATE_FORMAT), status),
    )
    order_id = cursor.lastrowid
    for product_index in random.sample(range(len(PRODUCTS)), random.randint(1, 3)):
        price = PRODUCTS[product_index][2]
        cursor.execute(
            "INSERT INTO order_items (order_id, product_id, quantity, unit_price) VALUES (?, ?, ?, ?)",
            (order_id, product_index + 1, random.randint(1, 3), price),
        )

conn.commit()

for table in ["customers", "products", "orders", "order_items"]:
    count = cursor.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
    print(f"{table}: {count}")

conn.close()
print(f"Database ready: {DB_FILE}")