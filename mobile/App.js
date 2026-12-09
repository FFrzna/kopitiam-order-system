import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';

const API_URL = process.env.EXPO_PUBLIC_API_URL || 'http://localhost:3000';
async function parseJsonSafe(res) {
  const text = await res.text();
  if (!text) {
    return {};
  }
  try {
    return JSON.parse(text);
  } catch {
    return { error: `Unexpected server response (HTTP ${res.status}).` };
  }
}

const NEXT_STATUS = {
  PREPARING: 'READY',
  READY: 'COMPLETED',
};

const ORDER_STEPS = [
  { key: 'PREPARING', label: 'Preparing' },
  { key: 'READY', label: 'Ready' },
  { key: 'COMPLETED', label: 'Completed' },
];

function notifyUser(title, message) {
  if (Platform.OS !== 'web') {
    Alert.alert(title, message);
  }
}

function getStepIndex(status) {
  const idx = ORDER_STEPS.findIndex((s) => s.key === status);
  return idx === -1 ? 0 : idx;
}

export default function App() {
  // Authentication state
  const [authToken, setAuthToken] = useState(null);
  const [currentUser, setCurrentUser] = useState(null);
  const [loginRole, setLoginRole] = useState('customer');
  const [authMode, setAuthMode] = useState('login'); // 'login' | 'register'
  const [authName, setAuthName] = useState('');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authLoading, setAuthLoading] = useState(false);

  // Navigation & operational state
  const [customerTab, setCustomerTab] = useState('menu'); // 'menu' | 'orders'
  const [vendorTab, setVendorTab] = useState('orders'); // 'orders' | 'inventory'
  const [menu, setMenu] = useState([]);
  const [orders, setOrders] = useState([]);
  const [cart, setCart] = useState({});
  const [pickupTime, setPickupTime] = useState('09:30');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [banner, setBanner] = useState(null);

  const showBanner = useCallback((type, text) => {
    setBanner({ type, text });
  }, []);

  const authHeaders = useMemo(() => {
    const headers = { 'Content-Type': 'application/json' };
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`;
    }
    return headers;
  }, [authToken]);

  const fetchMenu = useCallback(async () => {
    const res = await fetch(`${API_URL}/api/menu`);
    if (!res.ok) {
      throw new Error('Unable to load menu');
    }
    const data = await res.json();
    setMenu(data);
  }, []);

  const fetchOrders = useCallback(async () => {
    if (!authToken || !currentUser) {
      return;
    }
    const endpoint = currentUser.role === 'customer' ? '/api/orders/my' : '/api/orders';
    const res = await fetch(`${API_URL}${endpoint}`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    if (!res.ok) {
      throw new Error('Unable to load orders');
    }
    const data = await res.json();
    setOrders(data);
  }, [authToken, currentUser]);

  const refreshData = useCallback(async () => {
    if (!authToken) {
      return;
    }
    setLoading(true);
    try {
      await Promise.all([fetchMenu(), fetchOrders()]);
    } catch (err) {
      showBanner('error', err.message || 'Network error connecting to Kopitiam API.');
    } finally {
      setLoading(false);
    }
  }, [authToken, fetchMenu, fetchOrders, showBanner]);

  useEffect(() => {
    if (!authToken) {
      return undefined;
    }
    refreshData();
    // Auto-poll live order statuses every 5 seconds so customers & vendors stay synced.
    const intervalId = setInterval(() => {
      fetchOrders().catch(() => {});
    }, 5000);
    return () => clearInterval(intervalId);
  }, [authToken, refreshData, fetchOrders]);

  const submitAuth = async (emailVal, passwordVal, modeOverride, roleOverride, nameOverride) => {
    const mode = modeOverride || authMode;
    const role = roleOverride || loginRole;
    const email = (emailVal !== undefined ? emailVal : authEmail).trim();
    const password = passwordVal !== undefined ? passwordVal : authPassword;
    const name = (nameOverride !== undefined ? nameOverride : authName).trim();

    if (!email || !password || (mode === 'register' && !name)) {
      showBanner('error', 'Please fill in all required account fields.');
      return;
    }

    setAuthLoading(true);
    setBanner(null);

    try {
      const endpoint = mode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const body =
        mode === 'register' ? { name, email, password, role } : { email, password, role };

      const res = await fetch(`${API_URL}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const payload = await parseJsonSafe(res);

      if (!res.ok) {
        showBanner('error', payload.error || `Authentication failed (HTTP ${res.status}).`);
        notifyUser('Login Failed', payload.error || 'Authentication failed.');
        return;
      }

      setAuthToken(payload.token);
      setCurrentUser(payload.user);
      setCustomerTab('menu');
      setVendorTab('orders');
      setCart({});
      setAuthPassword('');
      showBanner('success', `Welcome, ${payload.user.name}!`);
    } catch (_err) {
      showBanner('error', `Unable to reach Kopitiam API at ${API_URL}. Check EXPO_PUBLIC_API_URL.`);
    } finally {
      setAuthLoading(false);
    }
  };

  const handleDemoLogin = (role) => {
    if (role === 'customer') {
      submitAuth('customer@kopitiam.my', 'customer123', 'login', 'customer');
    } else {
      submitAuth('vendor@kopitiam.my', 'vendor123', 'login', 'vendor');
    }
  };

  const handleLogout = () => {
    setAuthToken(null);
    setCurrentUser(null);
    setOrders([]);
    setCart({});
    setBanner(null);
  };

  const addToCart = (item) => {
    if (!item.is_available || item.stock <= 0) {
      return;
    }
    setCart((prev) => {
      const currentQty = prev[item.id] || 0;
      if (currentQty >= item.stock) {
        showBanner('error', `Only ${item.stock} left in stock for ${item.name}.`);
        return prev;
      }
      return { ...prev, [item.id]: currentQty + 1 };
    });
  };

  const updateCartQty = (itemId, delta) => {
    setCart((prev) => {
      const nextQty = (prev[itemId] || 0) + delta;
      if (nextQty <= 0) {
        const copy = { ...prev };
        delete copy[itemId];
        return copy;
      }
      const menuItem = menu.find((m) => m.id === itemId);
      if (menuItem && nextQty > menuItem.stock) {
        showBanner('error', `Only ${menuItem.stock} left in stock for ${menuItem.name}.`);
        return prev;
      }
      return { ...prev, [itemId]: nextQty };
    });
  };

  const cartItems = useMemo(() => {
    return Object.entries(cart)
      .map(([idStr, quantity]) => {
        const menuItem = menu.find((m) => m.id === Number(idStr));
        return menuItem ? { ...menuItem, quantity } : null;
      })
      .filter(Boolean);
  }, [cart, menu]);

  const cartTotal = useMemo(() => {
    const cents = cartItems.reduce(
      (sum, item) => sum + Math.round(Number(item.price) * 100) * item.quantity,
      0
    );
    return (cents / 100).toFixed(2);
  }, [cartItems]);

  const handlePlaceOrder = async () => {
    if (cartItems.length === 0) {
      showBanner('error', 'Your cart is empty. Add at least one kopitiam item.');
      notifyUser('Empty Cart', 'Add at least one kopitiam item.');
      return;
    }

    setSubmitting(true);
    setBanner(null);

    try {
      const res = await fetch(`${API_URL}/api/orders`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          customerName: currentUser.name,
          pickupTime: pickupTime.trim(),
          items: cartItems.map((item) => ({
            menuItemId: item.id,
            quantity: item.quantity,
          })),
        }),
      });

      const payload = await parseJsonSafe(res);

      if (res.status === 409) {
        const conflictMsg =
          payload.error || 'One or more items just sold out or have insufficient stock.';
        showBanner('error', `Stock Conflict (409): ${conflictMsg}`);
        notifyUser('Order Rejected (409 Conflict)', conflictMsg);
        await fetchMenu();
        return;
      }

      if (!res.ok) {
        const errMsg = payload.error || 'Could not place order.';
        showBanner('error', errMsg);
        notifyUser('Order Error', errMsg);
        return;
      }

      setCart({});
      setCustomerTab('orders');
      showBanner(
        'success',
        `Order #${payload.id} placed! Track your live status below.`
      );
      notifyUser('Order Confirmed', `Order #${payload.id} is now PREPARING!`);
      await refreshData();
    } catch (_err) {
      showBanner('error', 'Failed to reach server. Check EXPO_PUBLIC_API_URL.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleAvailability = async (item) => {
    try {
      const res = await fetch(`${API_URL}/api/menu/${item.id}/availability`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ is_available: !item.is_available }),
      });
      const payload = await parseJsonSafe(res);
      if (!res.ok) {
        showBanner('error', payload.error || 'Failed to toggle availability.');
        notifyUser('Update Failed', payload.error || 'Failed to toggle availability.');
        return;
      }
      await fetchMenu();
    } catch (_err) {
      showBanner('error', 'Network error updating item availability.');
    }
  };

  const handleRestock = async (item, amount = 5) => {
    try {
      const res = await fetch(`${API_URL}/api/menu/${item.id}/availability`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({
          stock: item.stock + amount,
          is_available: true,
        }),
      });
      if (!res.ok) {
        const payload = await parseJsonSafe(res);
        showBanner('error', payload.error || 'Failed to restock item.');
        return;
      }
      showBanner('success', `Restocked ${item.name} (+${amount}).`);
      await fetchMenu();
    } catch (_err) {
      showBanner('error', 'Network error restocking item.');
    }
  };

  const handleAdvanceOrder = async (order) => {
    const nextStatus = NEXT_STATUS[order.status];
    if (!nextStatus) {
      return;
    }
    try {
      const res = await fetch(`${API_URL}/api/orders/${order.id}/status`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!res.ok) {
        const payload = await parseJsonSafe(res);
        showBanner('error', payload.error || 'Failed to update order status.');
        return;
      }
      showBanner('success', `Order #${order.id} marked ${nextStatus}.`);
      await fetchOrders();
    } catch (_err) {
      showBanner('error', 'Network error updating order status.');
    }
  };

  // Unauthenticated Login / Sign-up screen
  if (!currentUser) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <StatusBar style="light" />
        <View style={styles.header}>
          <View>
            <Text style={styles.title}>Kopitiam Quick-Order</Text>
            <Text style={styles.subtitle}>Order ahead • Live pickup tracking</Text>
          </View>
        </View>

        <ScrollView contentContainerStyle={styles.authContainer}>
          <View style={styles.toggleRow}>
            <TouchableOpacity
              style={[styles.toggleBtn, loginRole === 'customer' && styles.toggleBtnActive]}
              onPress={() => {
                setLoginRole('customer');
                setBanner(null);
              }}
            >
              <Text
                style={[styles.toggleText, loginRole === 'customer' && styles.toggleTextActive]}
              >
                Customer Login
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.toggleBtn, loginRole === 'vendor' && styles.toggleBtnActive]}
              onPress={() => {
                setLoginRole('vendor');
                setBanner(null);
              }}
            >
              <Text style={[styles.toggleText, loginRole === 'vendor' && styles.toggleTextActive]}>
                Vendor Login
              </Text>
            </TouchableOpacity>
          </View>

          {banner && (
            <View
              style={[
                styles.banner,
                banner.type === 'error' ? styles.bannerError : styles.bannerSuccess,
              ]}
            >
              <Text style={styles.bannerText}>{banner.text}</Text>
              <TouchableOpacity onPress={() => setBanner(null)}>
                <Text style={styles.bannerDismiss}>Dismiss</Text>
              </TouchableOpacity>
            </View>
          )}

          <View style={styles.authCard}>
            <Text style={styles.authTitle}>
              {loginRole === 'customer' ? 'Customer Account' : 'Vendor Kitchen Portal'}
            </Text>
            <Text style={styles.authSubtitle}>
              {loginRole === 'customer'
                ? 'Sign in to order and track your live pickup status.'
                : 'Sign in to manage kopitiam stock and advance customer orders.'}
            </Text>

            <View style={styles.modeSwitchRow}>
              <TouchableOpacity
                style={[styles.modeChip, authMode === 'login' && styles.modeChipActive]}
                onPress={() => setAuthMode('login')}
              >
                <Text
                  style={[styles.modeChipText, authMode === 'login' && styles.modeChipTextActive]}
                >
                  Sign In
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modeChip, authMode === 'register' && styles.modeChipActive]}
                onPress={() => setAuthMode('register')}
              >
                <Text
                  style={[
                    styles.modeChipText,
                    authMode === 'register' && styles.modeChipTextActive,
                  ]}
                >
                  Create Account
                </Text>
              </TouchableOpacity>
            </View>

            {authMode === 'register' && (
              <>
                <Text style={styles.inputLabel}>Full Name</Text>
                <TextInput
                  style={styles.input}
                  placeholder={loginRole === 'customer' ? 'e.g. Aiman' : 'e.g. Kopitiam Counter 1'}
                  value={authName}
                  onChangeText={setAuthName}
                />
              </>
            )}

            <Text style={styles.inputLabel}>Email</Text>
            <TextInput
              style={styles.input}
              placeholder={
                loginRole === 'customer' ? 'customer@kopitiam.my' : 'vendor@kopitiam.my'
              }
              autoCapitalize="none"
              keyboardType="email-address"
              value={authEmail}
              onChangeText={setAuthEmail}
            />

            <Text style={styles.inputLabel}>Password</Text>
            <TextInput
              style={styles.input}
              placeholder="Minimum 6 characters"
              secureTextEntry
              value={authPassword}
              onChangeText={setAuthPassword}
            />

            <TouchableOpacity
              style={[styles.submitBtn, authLoading && styles.submitBtnDisabled]}
              onPress={() => submitAuth()}
              disabled={authLoading}
            >
              <Text style={styles.submitBtnText}>
                {authLoading
                  ? 'Please wait...'
                  : authMode === 'register'
                  ? `Register as ${loginRole === 'customer' ? 'Customer' : 'Vendor'}`
                  : `Sign In as ${loginRole === 'customer' ? 'Customer' : 'Vendor'}`}
              </Text>
            </TouchableOpacity>

            <View style={styles.demoDivider}>
              <Text style={styles.demoDividerText}>Quick Demo Access</Text>
            </View>

            <TouchableOpacity
              style={styles.demoBtn}
              onPress={() => handleDemoLogin(loginRole)}
              disabled={authLoading}
            >
              <Text style={styles.demoBtnText}>
                {loginRole === 'customer'
                  ? 'Demo Customer (customer@kopitiam.my)'
                  : 'Demo Vendor (vendor@kopitiam.my)'}
              </Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar style="light" />
      <View style={styles.header}>
        <View style={{ flex: 1, paddingRight: 8 }}>
          <Text style={styles.title}>
            {currentUser.role === 'vendor' ? 'Kopitiam Vendor' : 'Kopitiam Quick-Order'}
          </Text>
          <Text style={styles.subtitle}>
            {currentUser.name} ({currentUser.role.toUpperCase()})
          </Text>
        </View>
        <View style={styles.headerActions}>
          <TouchableOpacity style={styles.refreshBtn} onPress={refreshData} disabled={loading}>
            <Text style={styles.refreshBtnText}>{loading ? '...' : 'Refresh'}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.logoutBtn} onPress={handleLogout}>
            <Text style={styles.refreshBtnText}>Logout</Text>
          </TouchableOpacity>
        </View>
      </View>

      {currentUser.role === 'customer' ? (
        <View style={styles.toggleRow}>
          <TouchableOpacity
            style={[styles.toggleBtn, customerTab === 'menu' && styles.toggleBtnActive]}
            onPress={() => setCustomerTab('menu')}
          >
            <Text style={[styles.toggleText, customerTab === 'menu' && styles.toggleTextActive]}>
              Order Menu
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.toggleBtn, customerTab === 'orders' && styles.toggleBtnActive]}
            onPress={() => setCustomerTab('orders')}
          >
            <Text style={[styles.toggleText, customerTab === 'orders' && styles.toggleTextActive]}>
              My Orders ({orders.length})
            </Text>
          </TouchableOpacity>
        </View>
      ) : (
        <View style={styles.toggleRow}>
          <TouchableOpacity
            style={[styles.toggleBtn, vendorTab === 'orders' && styles.toggleBtnActive]}
            onPress={() => setVendorTab('orders')}
          >
            <Text style={[styles.toggleText, vendorTab === 'orders' && styles.toggleTextActive]}>
              Live Queue ({orders.length})
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.toggleBtn, vendorTab === 'inventory' && styles.toggleBtnActive]}
            onPress={() => setVendorTab('inventory')}
          >
            <Text style={[styles.toggleText, vendorTab === 'inventory' && styles.toggleTextActive]}>
              Menu & Stock
            </Text>
          </TouchableOpacity>
        </View>
      )}

      {banner && (
        <View
          style={[styles.banner, banner.type === 'error' ? styles.bannerError : styles.bannerSuccess]}
        >
          <Text style={styles.bannerText}>{banner.text}</Text>
          <TouchableOpacity onPress={() => setBanner(null)}>
            <Text style={styles.bannerDismiss}>Dismiss</Text>
          </TouchableOpacity>
        </View>
      )}

      <ScrollView contentContainerStyle={styles.scrollContent}>
        {currentUser.role === 'customer' && customerTab === 'menu' && (
          <View>
            <Text style={styles.sectionTitle}>Menu</Text>
            {loading && menu.length === 0 ? (
              <ActivityIndicator size="large" color="#4A2C2A" />
            ) : (
              menu.map((item) => {
                const soldOut = !item.is_available || item.stock <= 0;
                return (
                  <View key={item.id} style={[styles.card, soldOut && styles.cardSoldOut]}>
                    <View style={styles.cardInfo}>
                      <Text style={[styles.itemName, soldOut && styles.textMuted]}>{item.name}</Text>
                      <Text style={styles.itemMeta}>
                        {item.category} • RM {Number(item.price).toFixed(2)} • Stock: {item.stock}
                      </Text>
                    </View>
                    {soldOut ? (
                      <View style={styles.soldOutBadge}>
                        <Text style={styles.soldOutBadgeText}>SOLD OUT</Text>
                      </View>
                    ) : (
                      <TouchableOpacity style={styles.addBtn} onPress={() => addToCart(item)}>
                        <Text style={styles.addBtnText}>+ Add</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                );
              })
            )}

            <View style={styles.cartCard}>
              <Text style={styles.sectionTitle}>Your Order ({cartItems.length} items)</Text>
              {cartItems.length === 0 ? (
                <Text style={styles.emptyText}>Tap + Add on menu items to build your order.</Text>
              ) : (
                cartItems.map((item) => (
                  <View key={item.id} style={styles.cartRow}>
                    <Text style={styles.cartItemName}>{item.name}</Text>
                    <View style={styles.qtyControls}>
                      <TouchableOpacity
                        style={styles.qtyBtn}
                        onPress={() => updateCartQty(item.id, -1)}
                      >
                        <Text style={styles.qtyBtnText}>-</Text>
                      </TouchableOpacity>
                      <Text style={styles.qtyValue}>{item.quantity}</Text>
                      <TouchableOpacity
                        style={styles.qtyBtn}
                        onPress={() => updateCartQty(item.id, 1)}
                      >
                        <Text style={styles.qtyBtnText}>+</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                ))
              )}

              <Text style={styles.totalText}>Total: RM {cartTotal}</Text>

              <Text style={styles.inputLabel}>Pickup Time (HH:MM)</Text>
              <TextInput
                style={styles.input}
                placeholder="09:30"
                value={pickupTime}
                onChangeText={setPickupTime}
                maxLength={5}
              />

              <TouchableOpacity
                style={[styles.submitBtn, submitting && styles.submitBtnDisabled]}
                onPress={handlePlaceOrder}
                disabled={submitting}
              >
                <Text style={styles.submitBtnText}>
                  {submitting ? 'Submitting...' : 'Place Pickup Order'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        )}

        {currentUser.role === 'customer' && customerTab === 'orders' && (
          <View>
            <Text style={styles.sectionTitle}>Your Live Order Status</Text>
            {orders.length === 0 ? (
              <View style={styles.cartCard}>
                <Text style={styles.emptyText}>
                  You have not placed any orders yet. Switch to Order Menu to order!
                </Text>
              </View>
            ) : (
              orders.map((order) => {
                const activeStep = getStepIndex(order.status);
                return (
                  <View key={order.id} style={styles.trackerCard}>
                    <View style={styles.orderHeader}>
                      <Text style={styles.pickupNumber}>Order #{order.id}</Text>
                      <View
                        style={[
                          styles.statusBadge,
                          order.status === 'READY' && styles.statusBadgeReady,
                          order.status === 'COMPLETED' && styles.statusBadgeCompleted,
                        ]}
                      >
                        <Text
                          style={[
                            styles.statusBadgeText,
                            order.status === 'READY' && styles.statusBadgeTextReady,
                          ]}
                        >
                          {order.status}
                        </Text>
                      </View>
                    </View>

                    <Text style={styles.itemMeta}>
                      Pickup at {order.pickup_time} • Total: RM{' '}
                      {Number(order.total_amount).toFixed(2)}
                    </Text>

                    {order.status === 'READY' && (
                      <View style={styles.readyCallout}>
                        <Text style={styles.readyCalloutText}>
                          Your order is READY! Please collect Order #{order.id} at the counter.
                        </Text>
                      </View>
                    )}

                    {/* McDonald's-style 3-step order progress tracker */}
                    <View style={styles.stepperRow}>
                      {ORDER_STEPS.map((step, idx) => {
                        const reached = idx <= activeStep;
                        return (
                          <View key={step.key} style={styles.stepItem}>
                            <View style={[styles.stepDot, reached && styles.stepDotActive]}>
                              <Text style={styles.stepDotText}>{idx + 1}</Text>
                            </View>
                            <Text style={[styles.stepLabel, reached && styles.stepLabelActive]}>
                              {step.label}
                            </Text>
                          </View>
                        );
                      })}
                    </View>

                    {Array.isArray(order.items) &&
                      order.items.map((line, idx) => (
                        <Text key={idx} style={styles.orderLine}>
                          • {line.quantity}x {line.name}
                        </Text>
                      ))}
                  </View>
                );
              })
            )}
          </View>
        )}

        {currentUser.role === 'vendor' && vendorTab === 'orders' && (
          <View>
            <Text style={styles.sectionTitle}>Live Orders Queue</Text>
            {orders.length === 0 ? (
              <Text style={styles.emptyText}>No orders placed yet.</Text>
            ) : (
              orders.map((order) => {
                const next = NEXT_STATUS[order.status];
                return (
                  <View key={order.id} style={styles.orderCard}>
                    <View style={styles.orderHeader}>
                      <Text style={styles.itemName}>
                        #{order.id} • {order.customer_name} ({order.pickup_time})
                      </Text>
                      <Text style={styles.statusPill}>{order.status}</Text>
                    </View>
                    <Text style={styles.itemMeta}>
                      Total: RM {Number(order.total_amount).toFixed(2)}
                    </Text>
                    {Array.isArray(order.items) &&
                      order.items.map((line, idx) => (
                        <Text key={idx} style={styles.orderLine}>
                          • {line.quantity}x {line.name}
                        </Text>
                      ))}
                    {next && (
                      <TouchableOpacity
                        style={styles.advanceBtn}
                        onPress={() => handleAdvanceOrder(order)}
                      >
                        <Text style={styles.submitBtnText}>Mark {next}</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                );
              })
            )}
          </View>
        )}

        {currentUser.role === 'vendor' && vendorTab === 'inventory' && (
          <View>
            <Text style={styles.sectionTitle}>Inventory Control</Text>
            {menu.map((item) => (
              <View key={item.id} style={styles.card}>
                <View style={styles.cardInfo}>
                  <Text style={styles.itemName}>{item.name}</Text>
                  <Text style={styles.itemMeta}>
                    Stock: {item.stock} • Status: {item.is_available ? 'AVAILABLE' : 'SOLD OUT'}
                  </Text>
                </View>
                <View style={styles.opActions}>
                  <TouchableOpacity
                    style={styles.restockBtn}
                    onPress={() => handleRestock(item, 5)}
                  >
                    <Text style={styles.opBtnText}>+5 Stock</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.availBtn,
                      item.is_available ? styles.availBtnOn : styles.availBtnOff,
                    ]}
                    onPress={() => handleToggleAvailability(item)}
                  >
                    <Text style={styles.opBtnText}>
                      {item.is_available ? 'Mark Sold Out' : 'Mark Available'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#FAF6F0',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 12,
    backgroundColor: '#4A2C2A',
  },
  headerActions: {
    flexDirection: 'row',
    gap: 8,
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
    color: '#FFFDF9',
  },
  subtitle: {
    fontSize: 12,
    color: '#E5D3C5',
  },
  refreshBtn: {
    backgroundColor: '#6D433F',
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 8,
  },
  logoutBtn: {
    backgroundColor: '#B91C1C',
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 8,
  },
  refreshBtnText: {
    color: '#FFF',
    fontWeight: '600',
    fontSize: 13,
  },
  authContainer: {
    paddingBottom: 32,
  },
  authCard: {
    backgroundColor: '#FFFFFF',
    marginHorizontal: 16,
    marginTop: 8,
    borderRadius: 12,
    padding: 18,
    borderWidth: 1,
    borderColor: '#E7DDD0',
  },
  authTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#2B1B19',
  },
  authSubtitle: {
    fontSize: 13,
    color: '#6B5B53',
    marginTop: 4,
    marginBottom: 14,
  },
  modeSwitchRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 14,
  },
  modeChip: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#D6C7B6',
    alignItems: 'center',
  },
  modeChipActive: {
    backgroundColor: '#EFE6DA',
    borderColor: '#4A2C2A',
  },
  modeChipText: {
    color: '#6B5B53',
    fontWeight: '600',
  },
  modeChipTextActive: {
    color: '#4A2C2A',
    fontWeight: '700',
  },
  demoDivider: {
    alignItems: 'center',
    marginVertical: 14,
  },
  demoDividerText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#6B5B53',
  },
  demoBtn: {
    backgroundColor: '#2E7D32',
    paddingVertical: 11,
    borderRadius: 8,
    alignItems: 'center',
  },
  demoBtnText: {
    color: '#FFF',
    fontWeight: '700',
    fontSize: 13,
  },
  toggleRow: {
    flexDirection: 'row',
    margin: 16,
    marginBottom: 8,
    backgroundColor: '#E9DFD3',
    borderRadius: 10,
    padding: 4,
  },
  toggleBtn: {
    flex: 1,
    paddingVertical: 10,
    alignItems: 'center',
    borderRadius: 8,
  },
  toggleBtnActive: {
    backgroundColor: '#4A2C2A',
  },
  toggleText: {
    fontWeight: '600',
    color: '#4A2C2A',
  },
  toggleTextActive: {
    color: '#FFF',
  },
  banner: {
    marginHorizontal: 16,
    marginBottom: 8,
    padding: 12,
    borderRadius: 8,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  bannerError: {
    backgroundColor: '#FEE2E2',
    borderWidth: 1,
    borderColor: '#DC2626',
  },
  bannerSuccess: {
    backgroundColor: '#DCFCE7',
    borderWidth: 1,
    borderColor: '#16A34A',
  },
  bannerText: {
    flex: 1,
    color: '#1F2937',
    fontWeight: '500',
    marginRight: 8,
  },
  bannerDismiss: {
    color: '#374151',
    fontWeight: '700',
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingBottom: 32,
  },
  sectionTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: '#3A2321',
    marginBottom: 10,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    padding: 14,
    marginBottom: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#E7DDD0',
  },
  cardSoldOut: {
    backgroundColor: '#EFECE8',
    opacity: 0.72,
  },
  cardInfo: {
    flex: 1,
    paddingRight: 10,
  },
  itemName: {
    fontSize: 15,
    fontWeight: '700',
    color: '#2B1B19',
  },
  textMuted: {
    color: '#6B7280',
  },
  itemMeta: {
    fontSize: 13,
    color: '#6B5B53',
    marginTop: 4,
  },
  addBtn: {
    backgroundColor: '#2E7D32',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  addBtnText: {
    color: '#FFF',
    fontWeight: '700',
  },
  soldOutBadge: {
    backgroundColor: '#9CA3AF',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
  },
  soldOutBadgeText: {
    color: '#FFF',
    fontSize: 12,
    fontWeight: '700',
  },
  cartCard: {
    backgroundColor: '#FFF',
    borderRadius: 12,
    padding: 16,
    marginTop: 10,
    borderWidth: 1,
    borderColor: '#E7DDD0',
  },
  emptyText: {
    color: '#6B5B53',
    marginBottom: 8,
  },
  cartRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 6,
  },
  cartItemName: {
    flex: 1,
    fontWeight: '600',
    color: '#2B1B19',
  },
  qtyControls: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  qtyBtn: {
    backgroundColor: '#E9DFD3',
    width: 28,
    height: 28,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qtyBtnText: {
    fontWeight: '700',
    color: '#4A2C2A',
  },
  qtyValue: {
    marginHorizontal: 10,
    fontWeight: '700',
  },
  totalText: {
    fontSize: 16,
    fontWeight: '700',
    color: '#2E7D32',
    marginTop: 10,
    marginBottom: 12,
  },
  inputLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: '#4A2C2A',
    marginBottom: 4,
  },
  input: {
    backgroundColor: '#FAF6F0',
    borderWidth: 1,
    borderColor: '#D6C7B6',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginBottom: 12,
  },
  submitBtn: {
    backgroundColor: '#4A2C2A',
    paddingVertical: 13,
    borderRadius: 8,
    alignItems: 'center',
  },
  submitBtnDisabled: {
    opacity: 0.6,
  },
  submitBtnText: {
    color: '#FFF',
    fontWeight: '700',
    fontSize: 15,
  },
  trackerCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#E7DDD0',
  },
  pickupNumber: {
    fontSize: 18,
    fontWeight: '800',
    color: '#4A2C2A',
  },
  statusBadge: {
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  statusBadgeReady: {
    backgroundColor: '#DCFCE7',
  },
  statusBadgeCompleted: {
    backgroundColor: '#E5E7EB',
  },
  statusBadgeText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#92400E',
  },
  statusBadgeTextReady: {
    color: '#166534',
  },
  readyCallout: {
    marginTop: 10,
    padding: 10,
    borderRadius: 8,
    backgroundColor: '#DCFCE7',
    borderWidth: 1,
    borderColor: '#16A34A',
  },
  readyCalloutText: {
    color: '#166534',
    fontWeight: '700',
    fontSize: 13,
  },
  stepperRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 14,
    marginBottom: 10,
    paddingHorizontal: 8,
  },
  stepItem: {
    alignItems: 'center',
    flex: 1,
  },
  stepDot: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#E5E7EB',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  stepDotActive: {
    backgroundColor: '#2E7D32',
  },
  stepDotText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 12,
  },
  stepLabel: {
    fontSize: 12,
    color: '#6B7280',
    fontWeight: '600',
  },
  stepLabelActive: {
    color: '#166534',
    fontWeight: '700',
  },
  opActions: {
    gap: 6,
  },
  restockBtn: {
    backgroundColor: '#2E7D32',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    alignItems: 'center',
    marginBottom: 6,
  },
  availBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    alignItems: 'center',
  },
  availBtnOn: {
    backgroundColor: '#D97706',
  },
  availBtnOff: {
    backgroundColor: '#2563EB',
  },
  opBtnText: {
    color: '#FFF',
    fontSize: 12,
    fontWeight: '700',
  },
  orderCard: {
    backgroundColor: '#FFF',
    borderRadius: 10,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#E7DDD0',
  },
  orderHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  statusPill: {
    backgroundColor: '#FEF3C7',
    color: '#92400E',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    fontSize: 12,
    fontWeight: '700',
  },
  orderLine: {
    color: '#4B5563',
    marginTop: 4,
    fontSize: 13,
  },
  advanceBtn: {
    marginTop: 10,
    backgroundColor: '#2E7D32',
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: 'center',
  },
});
