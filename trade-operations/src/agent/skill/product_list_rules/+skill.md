---
description: Read before explaining or changing which products the order form hides or marks as new.
---

# Hidden and new products

- The order form's product list hides the products that `commercial_settings.product_hidden_when` names and marks as new those that `product_new_when` names; a new product is never hidden, and a hidden one can still be shown and ordered.
- Each is one yes-or-no expression over whole months back from today (999 where it never happened): `months_since_last_sale`, `months_since_last_purchase`, `months_since_last_order` (the smaller of the two) and `months_since_added` (since its first order, or since it first appeared here when nobody has ordered it), joined with `&&`, `||` and `!`.
- Config → Products → Hidden and new offers the usual picks; write an expression only when the administrator asks for a rule the list does not have, and say that the list will then show it as "Own rule".
