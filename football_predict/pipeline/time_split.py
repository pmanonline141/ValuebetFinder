"""
Time-based chronological dataset splitting to guarantee zero leakage.
"""

from typing import Tuple, Dict, Any
import pandas as pd


class TimeSplitter:
    def __init__(
        self,
        train_end_date: str = "2024-05-31",
        val_end_date: str = "2025-05-31",
        test_start_date: str = "2025-06-01",
    ):
        self.train_end = train_end_date
        self.val_end = val_end_date
        self.test_start = test_start_date

    def split_dataframe(
        self, df: pd.DataFrame
    ) -> Tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
        """
        Splits DataFrame chronologically based on utc_date:
        - Train: date <= train_end
        - Val:   train_end < date <= val_end
        - Test:  date >= test_start (Strict out-of-sample holdout)
        """
        # Ensure utc_date is formatted as date string comparison
        dates = df["utc_date"].str[:10]

        train_mask = dates <= self.train_end
        val_mask = (dates > self.train_end) & (dates <= self.val_end)
        test_mask = dates >= self.test_start

        train_df = df[train_mask].copy().sort_values("utc_date").reset_index(drop=True)
        val_df = df[val_mask].copy().sort_values("utc_date").reset_index(drop=True)
        test_df = df[test_mask].copy().sort_values("utc_date").reset_index(drop=True)

        return train_df, val_df, test_df
