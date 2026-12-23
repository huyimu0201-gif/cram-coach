from cram_coach.db import connect


def test_schema(tmp_path):
    with connect(tmp_path) as db:
        db.execute("insert into idx(body) values ('星轮计算')")
        assert (
            db.execute("select count(*) from idx where idx match '星轮计'").fetchone()[
                0
            ]
            == 1
        )
