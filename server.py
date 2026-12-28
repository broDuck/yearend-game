#!/usr/bin/env python3
import argparse, copy, hashlib, io, json, math, os, re, secrets, socket, sys, tempfile, threading, time, unicodedata
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT=Path(__file__).resolve().parent
IMAGE_TYPES = {'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp'}
STANDARD_RANK_POINTS = (3, 2, 1)
MUSIC_STAGES = ((1, 3), (2, 2), (5, 1))
ANSWER_TIME_LIMITS = {'price': 10, 'music': 10, 'unique': 10, 'auction': 10, 'drama': 20}
CLUE_POINT_CUT = 1
# 힌트가 참가자 화면에 도착하기까지 걸리는 시간. 이 안에 받은 답변은 힌트 전 점수로 인정합니다.
CLUE_GRACE = 1
# 열 손가락으로도 내기 어려운 초당 터치 수. 넘으면 잘못된 기록으로 봅니다.
TAPS_PER_SECOND_LIMIT = 100
PERSON_TIME_LIMIT = 60
PERSON_PASS_LIMIT = 3
PERSON_QUESTION_LIMIT = 25
PERSON_PRACTICE_TIME_LIMIT = 15

def norm(s):
    return re.sub(r'[^\w]', '', unicodedata.normalize('NFKC',str(s)).casefold())
def drama_clue(question):
    """초성 중 가운데 한 글자를 공개할 위치와 글자. 제목이 짧거나 초성과 글자 수가 다르면 None."""
    title = [c for c in unicodedata.normalize('NFC', question['answers'][0]) if c.isalnum()]
    spots = [i for i, c in enumerate(question['prompt']) if c.isalnum()]
    syllables = [i for i, c in enumerate(title) if '가' <= c <= '힣']
    if len(title) != len(spots) or len(syllables) < 3:
        return None
    middle = syllables[len(syllables) // 2]
    return {'index': spots[middle], 'letter': title[middle]}
def finite_number(v):
    if isinstance(v,bool): raise ValueError('숫자를 입력하세요.')
    n=float(v)
    if not math.isfinite(n): raise ValueError('올바른 숫자를 입력하세요.')
    return n

def rank_points(question, mode):
    if mode in ('price', 'unique'):
        return STANDARD_RANK_POINTS
    if mode in ('memory', 'stopwatch', 'reaction', 'tap'):
        return question.get('rankPoints', STANDARD_RANK_POINTS)
    return ()


def question_points(question, mode=None):
    awards = rank_points(question, mode)
    if awards:
        return awards[0]
    if mode == 'music':
        return MUSIC_STAGES[0][1]
    return question.get('points', question.get('reward', 1))


def clue_points(question):
    return max(1, question_points(question) - CLUE_POINT_CUT)


def rank_places(scores):
    places = {}
    previous = None
    for index, player in enumerate(sorted(scores, key=scores.get, reverse=True), 1):
        score = scores[player]
        if previous is None or not math.isclose(score, previous, rel_tol=0, abs_tol=1e-8):
            rank = index
            previous = score
        places[player] = rank
    return places


def person_pool(round_config):
    practice_image = round_config.get('practice', {}).get('image')
    return [index for index, question in enumerate(round_config['questions'])
            if question['image'] != practice_image]


class Game:
    legacy_fields = ('host', 'players', 'phase', 'r', 'q', 'answers', 'raw',
                    'rounds', 'result', 'version', 'opened')
    state_fields = (*legacy_fields, 'invite', 'screen', 'pending',
                    'music_stage', 'music_awards', 'music_submissions', 'answer_deadline',
                    'person_order', 'person_runs', 'practice', 'drama_order',
                    'couple_mode', 'couples', 'after_clue')

    def __init__(self,config):
        self.lock=threading.RLock(); self.host=secrets.token_urlsafe(24); self.config=config
        self.screen = secrets.token_urlsafe(24)
        self.reset()

    def snapshot(self):
        return {field: getattr(self, field) for field in self.state_fields}

    def restore(self, state):
        for field in self.state_fields:
            setattr(self, field, state[field])

    def reset(self):
        self.players={}; self.phase='lobby'; self.r=-1; self.q=-1; self.raw={}; self.rounds=[]; self.version=0
        self.reset_question()
        self.invite = secrets.token_urlsafe(24)
        self.pending = {}
        self.person_order = []
        self.person_runs = {}
        self.drama_order = []
        self.practice = False
        self.couple_mode = False
        self.couples = []
    def reset_question(self):
        self.answers = {}
        self.result = None
        self.opened = None
        self.answer_deadline = None
        self.music_stage = 0
        self.music_awards = {}
        self.music_submissions = {}
        self.after_clue = []
    def round(self): return self.config['rounds'][self.r]
    def question(self):
        if self.practice:
            return self.round()['practice']
        index = self.drama_order[self.q] if self.drama_order else self.q
        return self.round()['questions'][index]
    def open_clue(self, delay=0):
        """드라마 답변 시간이 절반 지났을 때의 힌트. 공개 전이거나 힌트가 없으면 None."""
        if self.phase != 'open' or self.round()['mode'] != 'drama' or self.answer_deadline is None:
            return None
        if time.time() < self.answer_deadline - ANSWER_TIME_LIMITS['drama'] / 2 + delay:
            return None
        return drama_clue(self.question())
    def answer_key(self, token=''):
        key = f'{self.r}:practice' if self.practice else f'{self.r}:{self.q}'
        mode = self.round()['mode']
        if mode == 'music':
            return f'{key}:{self.music_stage}'
        if mode == 'person' and token in self.person_runs:
            return f'{key}:{self.person_step(self.person_runs[token])}'
        return key

    def person_step(self, run):
        return run['correct'] + run['wrong'] + run['passed']

    def person_question(self, run):
        step = self.person_step(run)
        if self.practice:
            return self.question() if step == 0 else None
        return self.round()['questions'][self.person_order[step]] if step < len(self.person_order) else None

    def reset_person_runs(self):
        self.person_runs = {p: {'correct': 0, 'wrong': 0, 'passed': 0, 'last': None} for p in self.players}
    def join(self,name):
        name = name.strip() if isinstance(name, str) else ''
        if self.phase!='lobby': raise ValueError('이미 게임이 시작되었습니다.')
        if not 1<=len(name)<=16: raise ValueError('닉네임은 1~16자로 입력하세요.')
        if len(self.players)>=12: raise ValueError('최대 12명까지 참가할 수 있습니다.')
        if len(self.pending)>=24: raise ValueError('승인 대기 요청이 많습니다. 진행자에게 문의하세요.')
        names = (p['name'].casefold() for p in (*self.players.values(), *self.pending.values()))
        if name.casefold() in names: raise ValueError('이미 사용 중인 닉네임입니다.')
        token = secrets.token_urlsafe(20)
        self.pending[token] = {'name': name, 'id': secrets.token_urlsafe(12)}
        self.version += 1
        return token

    def review(self, request_id, approve):
        if self.phase != 'lobby':
            raise ValueError('대기실에서만 입장 요청을 처리할 수 있습니다.')
        token = next((token for token, request in self.pending.items() if request['id'] == request_id), None)
        if token is None:
            raise ValueError('이미 처리했거나 찾을 수 없는 입장 요청입니다.')
        if approve:
            if len(self.players) >= 12:
                raise ValueError('최대 12명까지 참가할 수 있습니다.')
            self.players[token] = {'name': self.pending[token]['name'], 'total': 0, 'budget': 100}
        del self.pending[token]

    def pair(self, names):
        if self.phase != 'lobby' or not self.couple_mode:
            raise ValueError('대기실에서 부부 모드를 켠 뒤에 묶을 수 있습니다.')
        if not isinstance(names, list) or len(names) != 2 or names[0] == names[1]:
            raise ValueError('서로 다른 참가자 두 명을 고르세요.')
        tokens = {p['name']: token for token, p in self.players.items()}
        if any(not isinstance(name, str) or name not in tokens for name in names):
            raise ValueError('참가자를 찾을 수 없습니다.')
        members = [tokens[name] for name in names]
        if any(token in couple['members'] for couple in self.couples for token in members):
            raise ValueError('이미 부부로 묶인 참가자가 있습니다.')
        self.couples.append({'id': secrets.token_urlsafe(8), 'members': members})

    def couple_board(self):
        rows = []
        for couple in self.couples:
            members = [{'name': self.players[p]['name'], 'total': self.players[p]['total'],
                        'submitted': p in self.answers} for p in couple['members']]
            rows.append({'id': couple['id'], 'name': ' & '.join(m['name'] for m in members),
                         'members': members, 'total': sum(m['total'] for m in members)})
        return sorted(rows, key=lambda c: (-c['total'], c['name']))

    def advance(self):
        if self.phase=='lobby':
            if not self.players: raise ValueError('참가자가 필요합니다.')
            if self.pending: raise ValueError('대기 중인 입장 요청을 먼저 처리하세요.')
            if self.couple_mode and not self.couples: raise ValueError('부부를 한 쌍 이상 묶으세요.')
            self.r = 0
            self.start_round()
            return
        elif self.phase=='round_intro':
            self.practice = 'practice' in self.round()
            self.q = -1 if self.practice else 0
            if self.practice:
                if self.round()['mode'] == 'person':
                    self.reset_person_runs()
            else:
                self.prepare_person_round()
        elif self.phase=='reveal':
            if self.practice:
                self.practice = False
                self.q = 0
                self.prepare_person_round()
            elif self.round()['mode']!='person' and self.q+1<self.round().get('drawCount', len(self.round()['questions'])): self.q+=1
            else:
                self.finish_round()
                if self.r+1==len(self.config['rounds']): self.phase='finished'; return
                self.r += 1
                self.start_round()
                return
        else: raise ValueError('현재 단계에서는 다음으로 이동할 수 없습니다.')
        self.reset_question()
        self.phase = 'ready'
    def start_round(self):
        self.phase = 'round_intro'
        self.practice = False
        self.q = -1
        self.reset_question()
        self.raw={p:0 for p in self.players}
        self.person_order = []
        self.person_runs = {}
        self.drama_order = []
        if 'drawCount' in self.round():
            self.drama_order = secrets.SystemRandom().sample(range(len(self.round()['questions'])),
                                                            self.round()['drawCount'])
        for player in self.players.values():
            player['budget'] = 100

    def prepare_person_round(self):
        if self.round()['mode'] == 'person':
            pool = person_pool(self.round())
            self.person_order = secrets.SystemRandom().sample(pool, min(PERSON_QUESTION_LIMIT, len(pool)))
            self.reset_person_runs()

    def person_limits(self):
        if self.practice:
            return 1, 1, PERSON_PRACTICE_TIME_LIMIT
        return len(self.person_order), PERSON_PASS_LIMIT, PERSON_TIME_LIMIT
    def finish_round(self):
        self.rounds.append({'title': self.round()['title'],
                            'awards': {p['name']: self.raw[token] for token, p in self.players.items()}})
    def action(self,action,data):
        if action=='advance': self.advance()
        elif action=='open':
            if self.phase!='ready': raise ValueError('준비 상태에서만 시작할 수 있습니다.')
            self.phase='open'; self.opened=time.time()
            mode = self.round()['mode']
            limit = self.person_limits()[2] if mode == 'person' else ANSWER_TIME_LIMITS.get(mode)
            self.answer_deadline = self.opened + limit if limit else None
        elif action=='close':
            if self.phase!='open': raise ValueError('답변 접수 중에만 마감할 수 있습니다.')
            self.close()
        elif action=='remove':
            if self.phase!='lobby': raise ValueError('대기실에서만 참가자를 제거할 수 있습니다.')
            for p,v in list(self.players.items()):
                if v['name']==data.get('name'):
                    del self.players[p]
                    self.couples = [c for c in self.couples if p not in c['members']]
                    break
        elif action=='couple_mode':
            if self.phase!='lobby': raise ValueError('대기실에서만 모드를 바꿀 수 있습니다.')
            if type(data.get('enabled')) is not bool: raise ValueError('모드 값이 잘못되었습니다.')
            self.couple_mode = data['enabled']
        elif action=='pair': self.pair(data.get('names'))
        elif action=='unpair':
            if self.phase!='lobby': raise ValueError('대기실에서만 부부 묶음을 풀 수 있습니다.')
            self.couples = [c for c in self.couples if c['id'] != data.get('couple')]
        elif action in ('approve', 'reject'):
            self.review(data.get('request'), action == 'approve')
        elif action=='reset': self.reset()
        else: raise ValueError('알 수 없는 동작입니다.')
        self.version+=1
    def submit(self,pid,key,value,skip=False):
        if pid not in self.players: raise ValueError('참가 정보를 찾을 수 없습니다. 다시 입장하세요.')
        if self.phase!='open' or key!=self.answer_key(pid): raise ValueError('현재 문제의 답변 접수 시간이 아닙니다.')
        if self.answer_deadline is not None and time.time() >= self.answer_deadline:
            raise ValueError('답변 시간이 끝났습니다.')
        mode=self.round()['mode']; p=self.players[pid]
        if mode=='person':
            self.submit_person(pid,value,skip)
            return
        if skip:
            raise ValueError('패스는 인물 퀴즈에서만 사용할 수 있습니다.')
        if pid in self.answers: raise ValueError('이미 제출했습니다.')
        if mode == 'reaction':
            if value != 'early' and (type(value) is not int or not 0 <= value <= 60000):
                raise ValueError('반응속도 측정값이 유효하지 않습니다.')
        elif mode == 'tap':
            seconds = self.question()['seconds']
            if type(value) is not int or not 0 <= value <= seconds * TAPS_PER_SECOND_LIMIT:
                raise ValueError('터치 수가 유효하지 않습니다.')
            if time.time() - self.opened < seconds:
                raise ValueError('아직 제한 시간이 끝나지 않았습니다.')
        elif mode in ('price','unique','auction','stopwatch'):
            v=finite_number(value)
            if mode!='stopwatch' and not v.is_integer(): raise ValueError('정수를 입력하세요.')
            if mode=='price' and not 0<=v<=1e10: raise ValueError('0~100억 원 사이로 입력하세요.')
            if mode=='unique' and not 1<=v<=30: raise ValueError('1~30 사이로 입력하세요.')
            if mode=='auction' and not 0<=v<=p['budget']: raise ValueError('남은 입찰 포인트 이내로 입력하세요.')
            if mode=='stopwatch' and not 0.05<=v<=120: raise ValueError('측정값이 유효하지 않습니다.')
            value=v if mode=='stopwatch' else int(v)
        elif mode=='memory':
            if not isinstance(value,list) or len(value)>30 or any(not isinstance(x,str) or len(x)>60 for x in value): raise ValueError('답변 형식이 잘못되었습니다.')
            allowed=set(self.question()['choices']); value=list(dict.fromkeys(value))
            if not set(value)<=allowed: raise ValueError('선택지에서 골라주세요.')
        elif mode in ('music', 'drama'):
            if mode == 'music' and pid in self.music_awards: raise ValueError('이미 이 문제를 맞혔습니다.')
            if not isinstance(value, str) or not 1 <= len(value.strip()) <= 120:
                raise ValueError('곡 제목을 입력하세요.' if mode == 'music' else '드라마 제목을 입력하세요.')
            value=value.strip()
            if self.open_clue(CLUE_GRACE): self.after_clue.append(pid)
        self.answers[pid]=value; self.version+=1

    def submit_person(self, pid, value, skip):
        run = self.person_runs[pid]
        question = self.person_question(run)
        if question is None:
            raise ValueError('모든 사진을 풀었습니다.')
        if skip:
            if run['passed'] >= self.person_limits()[1]:
                raise ValueError('패스 기회를 모두 사용했습니다.')
            outcome = 'passed'
        else:
            if not isinstance(value, str) or not 1 <= len(value.strip()) <= 120 or not norm(value):
                raise ValueError('인물 이름을 입력하세요.')
            outcome = 'correct' if norm(value) in {norm(name) for name in question['answers']} else 'wrong'
        run[outcome] += 1
        run['last'] = outcome
        self.version += 1

    def close(self):
        mode = self.round()['mode']
        if mode == 'person':
            gains = {p: run['correct'] - run['wrong'] for p, run in self.person_runs.items()}
            detail = {p: f"정답 {run['correct']} · 오답 {run['wrong']} · 패스 {run['passed']}"
                      for p, run in self.person_runs.items()}
            correct = self.question()['answers'][0] if self.practice else None
            self.reveal(correct, {}, gains, detail)
            return
        q = self.question()
        ans = self.answers
        scores = {}
        merit = {}
        detail = {}
        if mode == 'music':
            self.close_music(q)
            return
        if mode == 'drama':
            accepted = {norm(title) for title in q['answers']}
            gains = {p: clue_points(q) if p in self.after_clue else question_points(q)
                     for p, title in ans.items() if norm(title) in accepted}
            detail = {p: '오답' if p not in gains else '힌트 뒤 정답' if gains[p] < question_points(q) else '정답' for p in ans}
            self.reveal(q['answers'][0], ans, gains, detail)
            if 'revealImage' in q:
                self.result['image'] = q['revealImage']
            return
        if mode in ('price','stopwatch'):
            correct = q['answer'] if mode == 'price' else q['target']
            errors = {p: abs(v-correct) for p, v in ans.items()}
            scores = {p: -error for p, error in errors.items()}
            detail = {p: f'오차 {e:,.0f}원' if mode=='price' else f'오차 {e:.3f}초' for p, e in errors.items()}
        elif mode == 'reaction':
            scores = {p: -v for p, v in ans.items() if v != 'early'}
            correct = -max(scores.values()) if scores else None
            detail = {p: '초록색 전에 누름' if v == 'early' else '유효 기록' for p, v in ans.items()}
        elif mode == 'tap':
            scores = {p: v for p, v in ans.items() if v}
            correct = max(scores.values(), default=None)
            detail = {p: f"초당 {v / q['seconds']:.1f}번" for p, v in ans.items()}
        elif mode=='unique':
            counts = Counter(ans.values())
            correct = min((v for v, count in counts.items() if count == 1), default=None)
            scores = {p: -v for p, v in ans.items() if counts[v] == 1}
            detail = {p: '유일한 숫자' if p in scores else '중복' for p in ans}
        elif mode=='auction':
            correct = max(ans.values(), default=0) or None
            winners = {p for p, v in ans.items() if v == correct}
            for p, v in ans.items():
                if not self.practice:
                    self.players[p]['budget'] -= v
                detail[p] = '낙찰' if p in winners else '미낙찰'
            self.reveal(correct, ans, dict.fromkeys(winners, question_points(q)), detail, merit=ans)
            return
        elif mode=='memory':
            correct = q['items']
            keys = set(correct)
            for p, v in ans.items():
                hit = len(set(v) & keys)
                wrong = len(set(v) - keys)
                merit[p] = hit - wrong
                if hit > wrong:
                    scores[p] = hit - wrong
                detail[p] = f'정답 {hit}개 / 오답 {wrong}개'
        awards = rank_points(q, mode)
        places = rank_places(scores)
        for p, rank in places.items():
            detail[p] = f'{rank}위 / {detail[p]}'
        gains = {p: awards[rank - 1] for p, rank in places.items() if rank <= len(awards)}
        self.reveal(correct, ans, gains, detail, places, merit)

    def close_music(self, question):
        accepted = {norm(answer) for answer in question['answers']}
        _, points = MUSIC_STAGES[self.music_stage]
        self.music_submissions.update(self.answers)
        for player, answer in self.answers.items():
            if norm(answer) in accepted:
                self.music_awards[player] = {'points': points, 'stage': self.music_stage + 1}
        if self.music_stage + 1 < len(MUSIC_STAGES) and len(self.music_awards) < len(self.players):
            self.music_stage += 1
            self.answers = {}
            self.phase = 'ready'
            self.opened = None
            self.answer_deadline = None
            return
        gains = {p: award['points'] for p, award in self.music_awards.items()}
        detail = {p: f"{self.music_awards[p]['stage']}차 정답" if p in gains else '오답'
                  for p in self.music_submissions}
        self.reveal(question['answers'][0], self.music_submissions, gains, detail)

    def reveal(self, correct, answers, awarded, detail, places={}, merit={}):
        gains = {p: awarded.get(p, 0) for p in self.players}
        # 순위가 있는 사람, 받은 점수, 답을 낸 사람, 결과가 나은 사람 순서로 보여 줍니다.
        order = sorted(self.players, key=lambda p: (
            places.get(p, math.inf), -gains[p], p not in answers, -merit.get(p, 0)))
        if not self.practice:
            for p, gain in gains.items():
                self.raw[p] += gain
                self.players[p]['total'] += gain
        self.result={'correct':correct,'rows':[{'name':v['name'],'answer':answers.get(p),'gain':gains[p],'detail':detail.get(p,'미제출'),'raw':self.raw[p]} for p in order for v in (self.players[p],)]}; self.phase='reveal'
    def state(self,token='',host=False):
        me=self.players.get(token); board=sorted([{'name':v['name'],'total':v['total'],'raw':self.raw.get(p,0),'submitted':p in self.answers} for p,v in self.players.items()],key=lambda p:(-p['total'],p['name']))
        rounds = [{'title': r['title'], 'mode': r['mode'], 'hasPractice': 'practice' in r,
                   'count': min(PERSON_QUESTION_LIMIT, len(person_pool(r))) if r['mode']=='person' else r.get('drawCount', len(r['questions'])),
                   'maxPoints': min(PERSON_QUESTION_LIMIT, len(person_pool(r))) if r['mode']=='person' else
                                sum(sorted((question_points(q, r['mode']) for q in r['questions']), reverse=True)[:r.get('drawCount')]),
                   'answerTimeLimit': PERSON_TIME_LIMIT if r['mode']=='person' else ANSWER_TIME_LIMITS.get(r['mode'])}
                  for r in self.config['rounds']]
        data={'phase':self.phase,'title':self.config['title'],'rounds':rounds,'r':self.r,'q':self.q,'board':board,'count':len(self.answers),'history':self.rounds,'version':self.version,'me':{'name':me['name'],'budget':me['budget'],'submitted':token in self.answers,'answer':self.answers.get(token)} if me else None,'host':host}
        data['subtitle'] = self.config.get('subtitle', '')
        data['coupleMode'] = self.couple_mode
        data['prizes'] = self.config.get('prizes', {}).get('couple' if self.couple_mode else 'solo', [])
        if self.couple_mode:
            data['couples'] = self.couple_board()
        if self.phase in ('ready', 'open', 'reveal'):
            r=self.round(); mode=r['mode']
            data.update({'mode':mode,'roundTitle':r['title'],'key':self.answer_key(token),
                         'result':self.result,'opened':self.opened,'practice':self.practice})
            if self.phase == 'open' and self.answer_deadline is not None:
                data['answerTimeLeftMs'] = max(0, math.ceil((self.answer_deadline - time.time()) * 1000))
            if mode == 'person':
                count, passes, limit = self.person_limits()
                data['person'] = {'count': count, 'timeLimit': limit, 'finished': sum(
                    self.person_step(run) == count for run in self.person_runs.values())}
                if token in self.person_runs:
                    run = self.person_runs[token]
                    progress = {'answered': self.person_step(run), 'points': run['correct'] - run['wrong'],
                                'passesLeft': passes - run['passed'], 'last': run['last']}
                    if self.phase == 'open' and data.get('answerTimeLeftMs', 0) > 0:
                        q = self.person_question(run)
                        if q:
                            progress['image'] = q['image']
                    data['person']['me'] = progress
                return data
            q=self.question()
            question={k:v for k,v in q.items() if k not in ('answer','answers','items','youtube','audio','revealImage')}
            question['points'] = question_points(q, mode)
            if mode == 'drama' and self.phase == 'ready':
                question['prompt'] = '답변 접수를 시작하면 초성이 공개됩니다.'
                question.pop('hint', None)
            if mode == 'drama' and drama_clue(q):
                if clue_points(q) < question_points(q):
                    question['cluePoints'] = clue_points(q)
                clue = self.open_clue()
                if clue:
                    question['clue'] = clue
            awards = rank_points(q, mode)
            if awards:
                question['rankPoints'] = awards
            if mode=='memory':
                if self.phase=='ready': question['items']=q['items']; question.pop('choices',None)
                elif self.phase=='reveal': question['items']=q['items']
            data['question'] = question
            if mode == 'music' and self.phase != 'reveal':
                seconds, points = MUSIC_STAGES[self.music_stage]
                data['musicStage'] = {'number': self.music_stage + 1, 'seconds': seconds,
                                      'points': points, 'eligible': len(self.players) - len(self.music_awards),
                                      'last': self.music_stage + 1 == len(MUSIC_STAGES)}
                if me and token in self.music_awards:
                    data['me']['musicPoints'] = self.music_awards[token]['points']
                if host:
                    data['hostAnswer'] = q['answers'][0]
                    if 'audio' in q:
                        data['hostAudio'] = q['audio']
                    if 'youtube' in q:
                        clip = q['youtube']
                        data['hostClip'] = {**clip, 'end': clip['start'] + seconds}
        return data


def load_config(path):
    c=json.loads(Path(path).read_text(encoding='utf-8'))
    if not isinstance(c.get('title'),str) or not c.get('rounds'): raise ValueError('게임 제목과 라운드가 필요합니다.')
    if not isinstance(c.get('subtitle', ''), str): raise ValueError('부제는 문자열로 적어 주세요.')
    prizes = c.get('prizes', {})
    if (not isinstance(prizes, dict) or not set(prizes) <= {'solo', 'couple'}
            or any(not isinstance(names, list) or len(names) > 3
                   or any(not isinstance(name, str) or not name.strip() for name in names)
                   for names in prizes.values())):
        raise ValueError('상품은 solo와 couple에 1위부터 최대 3개까지 적어 주세요.')
    for r in c['rounds']:
        mode=r['mode']; assert mode in ('price','music','memory','stopwatch','unique','auction','person','drama','reaction','tap') and r['questions'] and r['title']
        if 'drawCount' in r and (mode != 'drama' or type(r['drawCount']) is not int
                                 or not 1 <= r['drawCount'] <= len(r['questions'])):
            raise ValueError('드라마 출제 수는 등록된 문제 수 이내의 양의 정수여야 합니다.')
        practice = [r['practice']] if 'practice' in r else []
        for q in practice + r['questions']:
            assert isinstance(q['prompt'],str)
            points = question_points(q)
            if type(points) is not int or points < 1:
                raise ValueError('문제 배점은 양의 정수여야 합니다.')
            if mode in ('memory', 'stopwatch', 'reaction', 'tap') and 'rankPoints' in q:
                awards = q['rankPoints']
                if (not isinstance(awards, list) or len(awards) != 3
                        or any(type(value) is not int for value in awards)
                        or not awards[0] > awards[1] > awards[2] > 0):
                    raise ValueError('순위 배점은 1위부터 3위까지 내림차순의 양의 정수여야 합니다.')
            if mode=='price': assert isinstance(q['answer'],int) and 0<=q['answer']<=1e10
            if mode in ('music', 'drama'):
                assert q['answers'] and all(isinstance(x,str) and norm(x) for x in q['answers'])
            if mode == 'drama' and 'revealImage' in q:
                image = q['revealImage']
                if not isinstance(image, str) or not re.fullmatch(r'/images/drama-[0-9]+\.jpg', image):
                    raise ValueError('드라마 퀴즈의 썸네일 경로가 잘못되었습니다.')
            if mode=='music':
                if 'audio' in q and q['audio'] != '/audio/practice.wav':
                    raise ValueError('지원하지 않는 음악 파일 경로입니다.')
                if 'youtube' in q:
                    clip = q['youtube']
                    if (not isinstance(clip, dict) or not isinstance(clip.get('id'), str)
                            or not re.fullmatch(r'[A-Za-z0-9_-]{11}', clip['id'])
                            or type(clip.get('start')) is not int or clip['start'] < 0):
                        raise ValueError('음악 문제의 YouTube 영상 ID나 시작 시각이 잘못되었습니다.')
            if mode=='memory': assert len(set(q['items']))==len(q['items']) and set(q['items'])<=set(q['choices']) and len(q['choices'])<=30
            if mode=='stopwatch': assert 1<=q['target']<=60
            if mode == 'tap' and (type(q.get('seconds')) is not int or not 1 <= q['seconds'] <= 60):
                raise ValueError('연타 문제의 seconds는 1~60 사이의 정수여야 합니다.')
            if mode=='person':
                if (not isinstance(q.get('image'), str)
                        or not re.fullmatch(r'/images/person-[0-9]+\.(?:jpg|jpeg|png|webp)', q['image'])
                        or not q.get('answers')
                        or not all(isinstance(x, str) and norm(x) for x in q['answers'])):
                    raise ValueError('인물 퀴즈에 사진 경로와 정답이 필요합니다.')
        if mode == 'person' and not person_pool(r):
            raise ValueError('인물 퀴즈에 본게임용 사진이 필요합니다.')
    return c

def lan_ip():
    try:
        with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as s: s.connect(('192.0.2.1',80)); return s.getsockname()[0]
    except OSError: return '127.0.0.1'

def base_url(value):
    try:
        parsed = urlparse(value)
        port = parsed.port
        if (parsed.scheme not in ('http', 'https') or not parsed.hostname
                or parsed.username is not None or parsed.path not in ('', '/')
                or any(c.isspace() or c in '?#\\' for c in value)
                or parsed.params or port == 0):
            raise ValueError()
    except ValueError as exc:
        raise argparse.ArgumentTypeError('http://서버주소:포트/ 또는 https://서버주소/ 형식으로 입력하세요.') from exc
    return f'{parsed.scheme}://{parsed.netloc}/'


class StateFile:
    def __init__(self, path, config):
        self.path = path
        # 부제와 상품 문구는 화면에만 쓰이므로 바꿔도 저장된 경기를 이어갈 수 있게 합니다.
        config = {key: value for key, value in config.items() if key not in ('subtitle', 'prizes')}
        self.config_hash = self.hash_config(config)
        legacy_rounds = [{key: value for key, value in r.items() if key != 'practice'}
                         for r in config['rounds']]
        self.legacy_config_hash = self.hash_config({**config, 'rounds': legacy_rounds})

    @staticmethod
    def hash_config(config):
        config_json = json.dumps(config, sort_keys=True, ensure_ascii=False).encode('utf-8')
        return hashlib.sha256(config_json).hexdigest()

    def load(self, game):
        try:
            saved = json.loads(self.path.read_text(encoding='utf-8'))
        except FileNotFoundError:
            self.save(game)
            return
        if not isinstance(saved, dict) or saved.get('format') != 1:
            raise ValueError('지원하지 않는 경기 저장 파일 형식입니다.')
        state = saved.get('game')
        if not isinstance(state, dict) or not all(field in state for field in game.legacy_fields):
            raise ValueError('경기 저장 파일에 필요한 데이터가 없습니다.')
        if saved.get('config_hash') != self.config_hash:
            if 'practice' in state or saved.get('config_hash') != self.legacy_config_hash:
                raise ValueError('문제 설정이 저장된 경기와 다릅니다. 새 경기에는 다른 --state-file 경로를 지정하세요.')
        migrated = game.snapshot() | state
        if any(not isinstance(migrated[field], str) or not re.fullmatch(r'[A-Za-z0-9_-]{32}', migrated[field])
               for field in ('host', 'invite', 'screen')):
            raise ValueError('경기 저장 파일의 접속 키가 잘못되었습니다.')
        game.restore(migrated)
        if not all(field in state for field in game.state_fields):
            self.save(game)

    def save(self, game):
        data = {'format': 1, 'config_hash': self.config_hash, 'game': game.snapshot()}
        temp_path = None
        try:
            with tempfile.NamedTemporaryFile(
                mode='w', encoding='utf-8', dir=self.path.parent, delete=False
            ) as temp:
                temp_path = Path(temp.name)
                json.dump(data, temp, ensure_ascii=False)
                temp.flush()
                os.fsync(temp.fileno())
            os.replace(temp_path, self.path)
            temp_path = None
        finally:
            if temp_path is not None:
                temp_path.unlink(missing_ok=True)


class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def send(self,body,status=200,ctype='application/json; charset=utf-8'):
        if not isinstance(body,bytes): body=json.dumps(body,ensure_ascii=False).encode()
        self.send_response(status); self.send_header('Content-Type',ctype); self.send_header('Content-Length',str(len(body))); self.send_header('Cache-Control','no-store'); self.send_header('X-Content-Type-Options','nosniff'); self.end_headers(); self.wfile.write(body)
    def do_GET(self):
        u=urlparse(self.path); path=u.path; g=self.server.game
        if path=='/api/state':
            with g.lock:
                state = self.visible_state()
            return self.send(state) if state is not None else self.forbidden()
        if path.startswith('/images/'):
            return self.question_image(path)
        if path in ('/api/info', '/qr.svg'):
            with g.lock:
                if not self.matches('X-Host', g.host):
                    invite_url = None
                else:
                    invite_url = self.invite_url()
            if invite_url is None:
                return self.forbidden()
            if path == '/api/info':
                return self.send({'join': invite_url})
            try:
                import qrcode, qrcode.image.svg
                im=qrcode.make(invite_url,image_factory=qrcode.image.svg.SvgPathImage,box_size=8,border=4); b=io.BytesIO(); im.save(b); return self.send(b.getvalue(),ctype='image/svg+xml')
            except ImportError: return self.send({'error':'QR 모듈 미설치'},404)
        files={'/':('index.html','text/html; charset=utf-8'),'/style.css':('style.css','text/css; charset=utf-8'),'/app.js':('app.js','text/javascript; charset=utf-8'),
               '/audio/practice.wav':('audio/practice.wav','audio/wav')}
        if path in files:
            f,typ=files[path]; return self.send((ROOT/'static'/f).read_bytes(),ctype=typ)
        return self.send({'error':'Not found'},404)
    def forbidden(self):
        return self.send({'error': '유효한 접속 키가 필요합니다.'}, 403)

    def matches(self, header, key):
        return secrets.compare_digest(self.headers.get(header, '').encode(), key.encode())

    def invite_url(self):
        return f'{self.server.join_url}#invite={self.server.game.invite}'

    def question_image(self, path):
        game = self.server.game
        mime = IMAGE_TYPES.get(Path(path).suffix)
        if not mime or not re.fullmatch(r'/images/[a-zA-Z0-9_-]+\.[a-z]+', path):
            return self.send({'error': 'Not found'}, 404)
        with game.lock:
            token = self.headers.get('X-Player', '')
            allowed = (self.matches('X-Host', game.host) or self.matches('X-Screen', game.screen)
                       or token in game.players)
            visible = False
            if game.phase in ('ready', 'open', 'reveal'):
                if game.round()['mode'] == 'person':
                    if game.phase == 'open' and token in game.person_runs and time.time() < game.answer_deadline:
                        question = game.person_question(game.person_runs[token])
                        visible = question is not None and question['image'] == path
                elif game.round()['mode'] == 'drama':
                    visible = game.phase == 'reveal' and game.result.get('image') == path
                else:
                    visible = game.question().get('image') == path
        if not allowed or not visible:
            return self.forbidden()
        try:
            body = (ROOT/'static'/path.lstrip('/')).read_bytes()
        except FileNotFoundError:
            return self.send({'error': '문제 사진을 찾을 수 없습니다.'}, 404)
        return self.send(body, ctype=mime)

    def visible_state(self):
        game = self.server.game
        token = self.headers.get('X-Player', '')
        if self.matches('X-Host', game.host):
            state = copy.deepcopy(game.state(host=True))
            state.update(inviteUrl=self.invite_url(), screenPath=f'/#screen={game.screen}',
                         pending=list(game.pending.values()))
            return state
        if token in game.players:
            return copy.deepcopy(game.state(token))
        if self.matches('X-Screen', game.screen):
            return copy.deepcopy(game.state())
        if token in game.pending:
            return {'access': 'pending', 'name': game.pending[token]['name']}
        if self.matches('X-Invite', game.invite):
            return {'access': 'invite', 'phase': game.phase, 'title': game.config['title'],
                    'subtitle': game.config.get('subtitle', '')}
        return None

    def may_update(self, path):
        game = self.server.game
        if path == '/api/host':
            return self.matches('X-Host', game.host)
        if path == '/api/join':
            return self.matches('X-Invite', game.invite)
        return self.headers.get('X-Player', '') in game.players

    def update_game(self, path, data):
        g=self.server.game
        if path == '/api/join':
            return {'token': g.join(data.get('name', ''))}
        if path == '/api/answer':
            g.submit(self.headers.get('X-Player', ''), data.get('key'), data.get('value'), data.get('pass') is True)
        else:
            g.action(data.get('action'), data)
        return {'ok': True}

    def do_POST(self):
        g=self.server.game
        path = urlparse(self.path).path
        if path not in ('/api/join', '/api/answer', '/api/host'):
            return self.send({'error':'Not found'},404)
        with g.lock:
            authorized = self.may_update(path)
        if not authorized:
            return self.forbidden()
        try:
            length=int(self.headers.get('Content-Length','0'))
            if not 0<length<=16384: raise ValueError('잘못된 요청입니다.')
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError('잘못된 요청입니다.')
            store = self.server.state_file
            with g.lock:
                authorized = self.may_update(path)
                if authorized:
                    previous = copy.deepcopy(g.snapshot()) if store else None
                    reply = self.update_game(path, data)
                    if store:
                        try:
                            store.save(g)
                        except OSError:
                            g.restore(previous)
                            raise
        except (ValueError, TypeError, KeyError, OverflowError) as exc:
            return self.send({'error': str(exc)}, 400)
        except OSError as exc:
            print(f'경기 상태 처리 실패: {exc}', file=sys.stderr, flush=True)
            return self.send({'error': '서버에서 요청을 저장하지 못했습니다. 진행자에게 알려주세요.'}, 503)
        return self.send(reply) if authorized else self.forbidden()

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8080)
    parser.add_argument('--bind', default='0.0.0.0', help='서버가 요청을 받을 IPv4 주소')
    address = parser.add_mutually_exclusive_group()
    address.add_argument('--ip', help='접속 주소에 표시할 LAN IP')
    address.add_argument('--base-url', type=base_url, help='세 화면에서 사용할 접속 주소')
    parser.add_argument('--config', type=Path, default=ROOT/'questions.json')
    parser.add_argument('--state-file', type=Path, help='재시작 후에도 유지할 경기 저장 파일')
    args = parser.parse_args()

    try:
        game = Game(load_config(args.config))
        store = StateFile(args.state_file, game.config) if args.state_file else None
        if store and store.path.resolve() == args.config.resolve():
            raise ValueError('--state-file과 --config는 별도 파일이어야 합니다.')
        with ThreadingHTTPServer((args.bind, args.port), Handler) as server:
            if store:
                store.load(game)
            server.game = game
            server.state_file = store
            local_url = f'http://127.0.0.1:{server.server_port}/'
            default_ip = lan_ip() if args.bind == '0.0.0.0' else args.bind
            server.join_url = args.base_url or f'http://{args.ip or default_ip}:{server.server_port}/'
            control_url = server.join_url if args.base_url or args.ip or args.bind != '0.0.0.0' else local_url
            print(f'참가 QR은 진행자 화면에 표시됩니다.\n진행자: {control_url}#host={game.host}\n공용 화면: {control_url}#screen={game.screen}', flush=True)
            server.serve_forever()
    except KeyboardInterrupt:
        pass
    except (OSError, ValueError, AssertionError, KeyError, TypeError, OverflowError) as exc:
        parser.exit(1, f'서버 시작 실패: {exc or "문제 설정을 확인하세요."}\n')
if __name__=='__main__': main()
