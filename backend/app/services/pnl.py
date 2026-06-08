from typing import Optional, Dict, Any


def calculate_pnl(trade) -> Dict[str, Optional[float]]:
    result: Dict[str, Any] = {
        "gross_pnl": None, "net_pnl": None,
        "planned_rr": None, "actual_rr": None,
    }

    multiplier = 1.0
    if trade.asset_type == "option":
        multiplier = 100.0
    elif trade.asset_type == "future":
        multiplier = float(getattr(trade, 'contract_multiplier', 1.0) or 1.0)

    stop_loss = getattr(trade, 'stop_loss', None)
    target_price = getattr(trade, 'target_price', None)
    if stop_loss and target_price:
        risk = abs(trade.entry_price - stop_loss)
        reward = abs(target_price - trade.entry_price)
        if risk > 0:
            result["planned_rr"] = round(reward / risk, 2)

    if trade.exit_price is None:
        return result

    price_diff = trade.exit_price - trade.entry_price
    if trade.side == "short":
        price_diff = -price_diff

    gross_pnl = round(price_diff * float(trade.quantity) * multiplier, 2)
    commissions = float(getattr(trade, 'commissions', 0.0) or 0.0)
    net_pnl = round(gross_pnl - commissions, 2)
    result["gross_pnl"] = gross_pnl
    result["net_pnl"] = net_pnl

    if stop_loss:
        risk_per_unit = abs(trade.entry_price - stop_loss)
        risk_amount = risk_per_unit * float(trade.quantity) * multiplier
        if risk_amount > 0:
            result["actual_rr"] = round(net_pnl / risk_amount, 2)

    return result
